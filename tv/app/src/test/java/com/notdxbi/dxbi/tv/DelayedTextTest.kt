package com.notdxbi.dxbi.tv

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.text.Cue
import androidx.media3.common.text.CueGroup
import androidx.media3.decoder.DecoderInputBuffer
import androidx.media3.exoplayer.FormatHolder
import androidx.media3.exoplayer.Renderer
import androidx.media3.exoplayer.RendererConfiguration
import androidx.media3.exoplayer.source.MediaSource.MediaPeriodId
import androidx.media3.exoplayer.source.SampleStream
import androidx.media3.extractor.text.CuesWithTiming
import java.lang.reflect.Proxy
import com.notdxbi.dxbi.tv.playback.VeraLeadOutput
import com.notdxbi.dxbi.tv.playback.VeraSignLines
import com.notdxbi.dxbi.tv.playback.VeraSignSink
import com.notdxbi.dxbi.tv.playback.VeraSubtitleClean
import com.notdxbi.dxbi.tv.playback.VeraSubtitleFile
import com.notdxbi.dxbi.tv.playback.VeraSubtitleLead
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test

/** What stands between the player, its subtitle renderer and the subtitles that one reads */
class DelayedTextTest {
    private var given: SampleStream? = null
    private var rendered = 0L
    private val draws = ArrayList<Long>()
    private var reading = false
    private var read = 0

    private inline fun <reified T> fake(crossinline does: (String, Array<Any?>) -> Any?): T =
        Proxy.newProxyInstance(T::class.java.classLoader, arrayOf(T::class.java)) { _, method, args -> does(method.name, args ?: emptyArray()) } as T

    private val renderer = fake<Renderer> { name, args ->
        when (name) {
            "enable", "replaceStream" -> { given = args.first { it is SampleStream } as SampleStream; null }
            "getStream" -> given
            "render" -> {
                rendered = args[0] as Long
                draws += rendered
                // (as Media3's own: one line each time)
                if (reading && given!!.readData(FormatHolder(), DecoderInputBuffer(DecoderInputBuffer.BUFFER_REPLACEMENT_MODE_NORMAL), 0) == C.RESULT_BUFFER_READ) read++
                null
            }
            "resetPosition", "disable" -> null
            "getState" -> state
            else -> error(name)
        }
    }
    private var state = Renderer.STATE_STARTED
    /** Each look at it takes a millisecond */
    private var time = 0L
    private val text = DelayedText(renderer, clock = { time += 1_000_000; time }) { 250_000 }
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
        // (a link that doesn't say what it is: Media3 passes that on, and it can be ASS)
        enable(stream(), ass.buildUpon().setCodecs(VeraSubtitleClean.MIME_AUTO).build())
        assertEquals(true, looked())
    }

    @Test
    fun subtitlesComeLaterByTheDelay() {
        text.render(1_000_000, 0)
        assertEquals(750_000, rendered)
    }

    /** Lines that start at these moments; those from [here] on are still to come over the network. [whole]: then the end */
    private fun lines(vararg startsMs: Long, whole: Boolean = false, here: () -> Int = { startsMs.size }) = fake<SampleStream> { name, args ->
        if (name == "isReady") read < here() || whole
        else if (read >= here()) {
            if (whole) (args[1] as DecoderInputBuffer).addFlag(C.BUFFER_FLAG_END_OF_STREAM)
            if (whole) C.RESULT_BUFFER_READ else C.RESULT_NOTHING_READ
        } else {
            (args[1] as DecoderInputBuffer).timeUs = startsMs[read] * 1000
            C.RESULT_BUFFER_READ
        }
    }

    /** At the moment lines up to [ms] should be there: a tenth of a second before */
    private fun draw(ms: Long): Int {
        draws.clear()
        text.render(ms * 1000 - 100_000 + 250_000, 0)
        assertEquals("the last one is for the moment itself", ms * 1000 - 100_000, draws.last())
        assertEquals("the others show nothing", true, draws.dropLast(1).all { it == 0L })
        return read
    }

    @Test
    fun afterAJumpEveryLineThatHasStartedIsReadAtOnce() {
        reading = true
        enable(lines(10, 20, 30, 40, 50, 60, 70), ass)
        // (40 says it's enough, and Media3 reads one more whenever it draws)
        assertEquals(5, draw(30))
        // in time: one at a time, as ever
        assertEquals(6, draw(31))
        assertEquals(1, draws.size)
        // a jump back starts over
        read = 0
        text.resetPosition(0, false)
        assertEquals(5, draw(30))
    }

    @Test
    fun itTakesSeveralGoesWhenThereAreTooMany() {
        reading = true
        enable(lines(*LongArray(200) { it.toLong() }), ass)
        assertEquals(65, draw(1000))
        assertEquals(130, draw(1010))
        assertEquals(195, draw(1020))
        assertEquals(200, draw(1030))
    }

    @Test
    fun whileTheVideoIsStoppedItReadsOnForATenthOfASecond() {
        reading = true
        state = Renderer.STATE_ENABLED
        enable(lines(*LongArray(1000) { it.toLong() }), ass)
        // (64, then one for each millisecond, and Media3's own)
        assertEquals(64 + 99 + 1, draw(2000))
        // and no further than it has to
        read = 0
        text.resetPosition(0, false)
        assertEquals(102, draw(99))
    }

    @Test
    fun linesThatArentHereYetArentWaitedFor() {
        reading = true
        var here = 2
        enable(lines(10, 20, 30, 40, here = { here }), ass)
        assertEquals(2, draw(35))
        // (a draw at 0 makes the next one show its lines again, so a gap must not have one each time)
        for (ms in 36L..40L) {
            assertEquals(2, draw(ms))
            assertEquals(1, draws.size)
        }
        here = 4
        assertEquals(4, draw(41))
    }

    @Test
    fun afterTheLastLineItStopsReadingAhead() {
        reading = true
        enable(lines(10, 20, whole = true), ass)
        draw(30)
        for (ms in 31L..35L) {
            draw(ms)
            assertEquals(1, draws.size)
        }
        // a jump back starts over
        read = 0
        text.resetPosition(0, false)
        draw(30)
        assertEquals(true, draws.size > 1)
    }

    @Test
    fun otherSubtitlesAreReadAsEver() {
        reading = true
        enable(lines(10, 20, 30, 40), srt)
        assertEquals(1, draw(30))
        assertEquals(2, draw(31))
    }

    @Test
    fun aLineCountsFromWhereItsVideoStarts() {
        reading = true
        text.enable(RendererConfiguration.DEFAULT, arrayOf(ass), lines(10, 20, 30, 40), 0, false, true, 0, 1_000_000, MediaPeriodId(Any()))
        assertEquals(3, draw(1010))
    }

    // ---- Subtitles that sync themselves show another file, or this one at another timing

    private val onScreen = ArrayList<String>()
    private var lead: VeraSubtitleLead? = null
    private val out = VeraLeadOutput({ group -> onScreen += group.cues.joinToString("+") { it.text.toString() } }, { it.run() }) { lead }
    private val led = DelayedText(renderer, output = out) { 250_000 }
    private fun file(vararg lines: Pair<Long, String>) = VeraSubtitleFile(
        lines.map { (ms, text) -> CuesWithTiming(listOf(Cue.Builder().setText(text).build()), ms * 1000, 1_000_000) }, replaces = false,
    )

    private fun turnOn(track: String) =
        led.enable(RendererConfiguration.DEFAULT, arrayOf(srt.buildUpon().setId(track).build()), stream(), 0, false, true, 0, 5_000_000, MediaPeriodId(Any()))

    private fun at(videoMs: Long): List<String> {
        onScreen.clear()
        led.render(5_000_000 + videoMs * 1000, 0)
        return onScreen.toList()
    }

    @Test
    fun aLeadShowsItsFileAtItsTimingOnTopOfTheViewersDelay() {
        turnOn("1:addon:0")
        lead = VeraSubtitleLead("1:addon:0", "addon:1", file(4000L to "a", 6000L to "b"), 1.0, 2.0)
        // (two seconds on in the file, a quarter back: 4.0 is at 2.25)
        assertEquals(listOf(""), at(2249))
        assertEquals(listOf("a"), at(2250))
        assertEquals(emptyList<String>(), at(2600))
        assertEquals(listOf(""), at(3250))
        assertEquals(listOf("b"), at(4300))
        // the renderer goes on reading, at its own time
        assertEquals(5_000_000 + 4_300_000 - 250_000, rendered)
        // another timing, or another file, shows at once
        lead = VeraSubtitleLead("1:addon:0", "addon:1", lead!!.file, 1.0, 0.0)
        assertEquals(listOf("a"), at(4310))
        lead = VeraSubtitleLead("1:addon:0", "addon:2", file(4000L to "c"), 1.0, 0.0)
        assertEquals(listOf("c"), at(4320))
        // and after a jump the line there is drawn anew
        led.resetPosition(0, false)
        assertEquals(listOf("c"), at(4320))
    }

    @Test
    fun theRenderersOwnLinesOnlyShowWithoutOne() {
        fun own() = onScreen.apply { clear(); out.onCues(CueGroup(listOf(Cue.Builder().setText("own").build()), 0)) }.toList()
        turnOn("1:addon:0")
        at(0)
        assertEquals(listOf("own"), own())
        // (one for another subtitle says nothing about this)
        lead = VeraSubtitleLead("1:addon:1", "addon:1", file(0L to "a"), 1.0, 1.0)
        assertEquals(emptyList<String>(), at(0))
        assertEquals(listOf("own"), own())
        lead = VeraSubtitleLead("1:addon:0", "addon:1", file(0L to "a"), 1.0, 1.0)
        assertEquals(listOf("a"), at(0))
        assertEquals(emptyList<String>(), own())
        // turned off: the renderer's empty screen gets through
        led.disable()
        assertEquals(listOf("own"), own())
    }

    @Test
    fun signsOfTheFileThatShowsAreDrawnAndNotTheOthers() {
        val told = ArrayList<String>()
        val sink = object : VeraSignSink {
            override fun track(head: String?) { told += "track" }
            override fun line(startMs: Long, lengthMs: Long, line: ByteArray) { told += "line" }
            override fun file(name: String) { told += name }
            override fun jumped() { told += "jump" }
        }
        val text = DelayedText(renderer, sink, output = out) { 0 }
        text.enable(RendererConfiguration.DEFAULT, arrayOf(srt.buildUpon().setId("x").build()), stream(), 0, false, true, 0, 0, MediaPeriodId(Any()))
        told.clear()
        val signs = file(1000L to VeraSignLines.behind("Exit", "mine"))
        lead = VeraSubtitleLead("x", "b", signs, 1.0, 0.0)
        onScreen.clear()
        text.render(1_000_000, 0)
        text.render(1_100_000, 0)
        assertEquals(listOf("track", "mine"), told)
        assertEquals(listOf("Exit"), onScreen)
    }
}
