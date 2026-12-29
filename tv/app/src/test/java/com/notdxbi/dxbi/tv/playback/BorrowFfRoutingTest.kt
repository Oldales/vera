package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.C
import androidx.media3.common.MimeTypes
import androidx.media3.exoplayer.RendererCapabilities
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Proves the section 4 Media3 1.9.5 routing invariant: `BORROW_FF_IDS` never bind to `MediaCodecAudioRenderer`
 * even when the TV's HDMI sink advertises support for everything, while the TV's own tracks (Dolby, Atmos, DTS, AAC)
 * keep their exact renderer support both before and after borrowing (`BorrowAudioSpec.lean`, section 9).
 */
class BorrowFfRoutingTest {

    private enum class Renderer { MEDIACODEC, FFMPEG, NONE }

    private fun pickRenderer(mcSupport: Int, ffSupport: Int): Renderer {
        val mc = RendererCapabilities.getFormatSupport(mcSupport)
        val ff = RendererCapabilities.getFormatSupport(ffSupport)
        return when {
            mc >= ff && mc > C.FORMAT_UNSUPPORTED_TYPE -> Renderer.MEDIACODEC
            ff > mc -> Renderer.FFMPEG
            else -> Renderer.NONE
        }
    }

    private fun handled() = RendererCapabilities.create(C.FORMAT_HANDLED)
    private fun unsupported() = RendererCapabilities.create(C.FORMAT_UNSUPPORTED_TYPE)

    @Test
    fun ffSlotsAlwaysRejectedByMediaCodecEvenWhenSinkSaysYesToEverything() {
        for (id in VeraStandbySlots.BORROW_FF_IDS) {
            assertTrue(VeraStandbySlots.isBorrowFfSlot(id))
            assertFalse(VeraStandbySlots.allowsMediaCodec(id))
            var baseCalled = false
            val mc = VeraStandbySlots.mediaCodecSupport(id) {
                baseCalled = true
                handled()
            }
            assertFalse("must reject before MediaCodecAudioRenderer checks audioSink.supportsFormat", baseCalled)
            assertEquals(C.FORMAT_UNSUPPORTED_TYPE, RendererCapabilities.getFormatSupport(mc))
            assertEquals(Renderer.FFMPEG, pickRenderer(mc, handled()))
        }
    }

    @Test
    fun ffSlotsBindToFfmpegWhenSinkSaysNoToEverything() {
        for (id in VeraStandbySlots.BORROW_FF_IDS) {
            val mc = VeraStandbySlots.mediaCodecSupport(id) { unsupported() }
            assertEquals(C.FORMAT_UNSUPPORTED_TYPE, RendererCapabilities.getFormatSupport(mc))
            assertEquals(Renderer.FFMPEG, pickRenderer(mc, handled()))
            assertEquals(Renderer.NONE, pickRenderer(mc, unsupported()))
        }
    }

    @Test
    fun ownTracksAndMcSlotsKeepExactSupportBeforeAndAfterBorrowing() {
        val ownIds = listOf(
            "0:1", "0:2", "audio-eac3-atmos", "audio-dts-hd",
            MimeTypes.AUDIO_AC3, MimeTypes.AUDIO_E_AC3_JOC, MimeTypes.AUDIO_DTS,
            VeraStandbySlots.BORROW_MC_IDS[0], VeraStandbySlots.BORROW_MC_IDS[1],
            null,
        )
        // Before, during, and after visiting a borrowed FF slot, every own track delegates directly to base.
        for (phase in listOf("before", "during", "after")) {
            for (id in ownIds) {
                assertFalse("$phase $id", VeraStandbySlots.isBorrowFfSlot(id))
                assertTrue("$phase $id", VeraStandbySlots.allowsMediaCodec(id))
                val sinkYes = VeraStandbySlots.mediaCodecSupport(id) { handled() }
                assertEquals("$phase yes $id", Renderer.MEDIACODEC, pickRenderer(sinkYes, handled()))
                val sinkNo = VeraStandbySlots.mediaCodecSupport(id) { unsupported() }
                assertEquals("$phase no $id", Renderer.FFMPEG, pickRenderer(sinkNo, handled()))
                assertEquals("$phase none $id", Renderer.NONE, pickRenderer(sinkNo, unsupported()))
            }
            if (phase == "during") {
                val ff = VeraStandbySlots.mediaCodecSupport(VeraStandbySlots.BORROW_FF_IDS[0]) { handled() }
                assertEquals(Renderer.FFMPEG, pickRenderer(ff, handled()))
            }
        }
    }

    @Test
    fun borrowFfSlotDummyMimeIsSupportedByFfmpegSlotGroup() {
        val groups = VeraStandbySlots.borrowSlotGroups(includeFfmpeg = true)
        val ffGroups = groups.filter { VeraStandbySlots.isBorrowFfSlot(it.id) }
        val mcGroups = groups.filter { it.id in VeraStandbySlots.BORROW_MC_IDS }
        assertEquals(2, ffGroups.size)
        assertEquals(2, mcGroups.size)
        for (g in ffGroups) {
            assertEquals(MimeTypes.AUDIO_E_AC3, g.getFormat(0).sampleMimeType)
        }
        for (g in mcGroups) {
            assertEquals(MimeTypes.AUDIO_AAC, g.getFormat(0).sampleMimeType)
        }
    }

    /** Media3 makes its own renderer, then FFmpeg's, and each tells the sound output to report to it: the last one is heard. Ours is
     *  made in the place of the first, so that stays FFmpeg's (`same_one_hears` in the spec). */
    @Test
    fun oursIsMadeBeforeTheOnesAfterIt() {
        fun renderer(name: String) = java.lang.reflect.Proxy.newProxyInstance(javaClass.classLoader, arrayOf(androidx.media3.exoplayer.Renderer::class.java)) { _, m, _ ->
            when (m.name) { "toString", "getName" -> name; else -> null }
        } as androidx.media3.exoplayer.Renderer
        // (one of Media3's own, without what its constructor needs of Android)
        val unsafe = Class.forName("sun.misc.Unsafe")
        val medias = unsafe.getMethod("allocateInstance", Class::class.java)
            .invoke(unsafe.getDeclaredField("theUnsafe").apply { isAccessible = true }.get(null), androidx.media3.exoplayer.audio.MediaCodecAudioRenderer::class.java) as androidx.media3.exoplayer.Renderer
        val made = ArrayList<String>()
        val own = VeraAudioRenderers { made += "ours"; renderer("ours") }
        own.add(medias) // (as DefaultRenderersFactory.buildAudioRenderers does: at the end, then the extensions by their place)
        made += "ffmpeg"
        own.add(1, renderer("ffmpeg"))
        assertEquals(listOf("ours", "ffmpeg"), made)
        assertEquals(listOf("ours", "ffmpeg"), own.map { it.toString() })
    }
}
