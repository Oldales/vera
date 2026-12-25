package com.notdxbi.dxbi.tv

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.decoder.DecoderInputBuffer
import androidx.media3.exoplayer.FormatHolder
import androidx.media3.exoplayer.Renderer
import androidx.media3.exoplayer.RendererConfiguration
import androidx.media3.exoplayer.source.MediaSource.MediaPeriodId
import androidx.media3.exoplayer.source.SampleStream
import java.lang.reflect.Proxy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test

/** What stands between the player, its subtitle renderer and the subtitles that one reads */
class DelayedTextTest {
    private var given: SampleStream? = null
    private var rendered = 0L

    private inline fun <reified T> fake(crossinline does: (String, Array<Any?>) -> Any?): T =
        Proxy.newProxyInstance(T::class.java.classLoader, arrayOf(T::class.java)) { _, method, args -> does(method.name, args ?: emptyArray()) } as T

    private val renderer = fake<Renderer> { name, args ->
        when (name) {
            "enable", "replaceStream" -> { given = args.first { it is SampleStream } as SampleStream; null }
            "getStream" -> given
            "render" -> { rendered = args[0] as Long; null }
            else -> error(name)
        }
    }
    private val text = DelayedText(renderer) { 250_000 }
    private val ass = Format.Builder().setSampleMimeType(MimeTypes.APPLICATION_MEDIA3_CUES).setCodecs(MimeTypes.TEXT_SSA).build()
    private val srt = ass.buildUpon().setCodecs(MimeTypes.APPLICATION_SUBRIP).build()

    /** Its sample holds no lines at all: looking into it can only go wrong */
    private fun stream(result: Int = C.RESULT_BUFFER_READ, end: Boolean = false) = fake<SampleStream> { name, args ->
        check(name == "readData")
        (args[1] as DecoderInputBuffer).run {
            if (end) addFlag(C.BUFFER_FLAG_END_OF_STREAM)
            else { ensureSpaceForWrite(1); data!!.put(7) }
        }
        result
    }

    private fun enable(stream: SampleStream, format: Format) =
        text.enable(RendererConfiguration.DEFAULT, arrayOf(format), stream, 0, false, true, 0, 0, MediaPeriodId(Any()))

    private fun looked(flags: Int = 0): Boolean =
        runCatching { given!!.readData(FormatHolder(), DecoderInputBuffer(DecoderInputBuffer.BUFFER_REPLACEMENT_MODE_NORMAL), flags) }.isFailure

    @Test
    fun thePlayerSeesItsOwnStream() {
        // (another one would make it start the subtitles over again and again)
        assertNull(text.stream)
        val first = stream()
        enable(first, ass)
        assertNotSame(first, given)
        assertSame(first, text.stream)
        val second = stream()
        text.replaceStream(arrayOf(ass), second, 0, 0, MediaPeriodId(Any()))
        assertSame(second, text.stream)
    }

    @Test
    fun onlyLinesOfAnAssTrackThatAreReallyReadAreLookedAt() {
        enable(stream(), ass)
        assertEquals(true, looked())
        for (flags in listOf(SampleStream.FLAG_PEEK, SampleStream.FLAG_OMIT_SAMPLE_DATA)) assertEquals(false, looked(flags))
        enable(stream(end = true), ass)
        assertEquals(false, looked())
        enable(stream(C.RESULT_NOTHING_READ), ass)
        assertEquals(false, looked())
        enable(stream(), srt)
        assertEquals(false, looked())
    }

    @Test
    fun subtitlesComeLaterByTheDelay() {
        text.render(1_000_000, 0)
        assertEquals(750_000, rendered)
    }
}
