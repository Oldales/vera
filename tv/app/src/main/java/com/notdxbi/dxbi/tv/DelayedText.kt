package com.notdxbi.dxbi.tv

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.Timeline
import androidx.media3.common.util.UnstableApi
import androidx.media3.decoder.DecoderInputBuffer
import androidx.media3.exoplayer.FormatHolder
import androidx.media3.exoplayer.Renderer
import androidx.media3.exoplayer.RendererConfiguration
import androidx.media3.exoplayer.source.MediaSource.MediaPeriodId
import androidx.media3.exoplayer.source.SampleStream
import androidx.media3.extractor.text.CueDecoder
import androidx.media3.extractor.text.CueEncoder
import com.notdxbi.dxbi.tv.playback.VeraSignLines
import com.notdxbi.dxbi.tv.playback.VeraSignSink
import com.notdxbi.dxbi.tv.playback.VeraSubtitleClean
import com.notdxbi.dxbi.tv.playback.VeraSubtitleSigns

/**
 * The subtitle renderer, told the position [delayUs] earlier: subtitle sync (positive = later). What it reads goes through
 * [TimedSigns] first, where the lines for libass go to [signs].
 *
 * By itself Media3's renderer reads one line each time it draws. That's too slow just after a jump into a scene whose signs
 * are written once per frame, so here it reads on until it's a little ahead (rules and proofs: `vera/proofs/SubtitleReadSpec.lean`).
 */
@OptIn(UnstableApi::class)
class DelayedText(
    private val renderer: Renderer, private val signs: VeraSignSink? = null, private val clock: () -> Long = System::nanoTime,
    private val delayUs: () -> Long,
) : Renderer by renderer {
    private var lines: TimedSigns? = null

    override fun render(positionUs: Long, elapsedRealtimeUs: Long) {
        val now = positionUs - delayUs()
        val soon = now + AHEAD
        lines?.let { lines ->
            var left = AT_ONCE
            // (stopped, it draws about once a second, and neither sound nor picture waits)
            val until = if (renderer.state == Renderer.STATE_STARTED) null else clock() + STOPPED_NS
            while ((left-- > 0 || until != null && clock() < until) && lines.late(soon)) {
                val before = lines.reads
                // (at the very start nothing shows yet, so the lines on their way there don't all come out one after another.
                // The draw after it then shows its lines anew, so it's only for when there's something to read)
                renderer.render(0, elapsedRealtimeUs)
                if (lines.reads == before) break
            }
        }
        renderer.render(now, elapsedRealtimeUs)
    }

    override fun resetPosition(positionUs: Long, sampleStreamIsResetToKeyFrame: Boolean) {
        lines?.jumped()
        renderer.resetPosition(positionUs, sampleStreamIsResetToKeyFrame)
    }

    private fun timed(stream: SampleStream, formats: Array<Format>, offsetUs: Long) =
        TimedSigns(stream, formats.firstOrNull(), offsetUs, signs).also { lines = it }

    override fun enable(
        configuration: RendererConfiguration, formats: Array<Format>, stream: SampleStream, positionUs: Long, joining: Boolean,
        mayRenderStartOfStream: Boolean, startPositionUs: Long, offsetUs: Long, mediaPeriodId: MediaPeriodId,
    ) = renderer.enable(
        configuration, formats, timed(stream, formats, offsetUs), positionUs, joining, mayRenderStartOfStream, startPositionUs, offsetUs, mediaPeriodId,
    )

    override fun replaceStream(
        formats: Array<Format>, stream: SampleStream, startPositionUs: Long, offsetUs: Long, mediaPeriodId: MediaPeriodId,
    ) = renderer.replaceStream(formats, timed(stream, formats, offsetUs), startPositionUs, offsetUs, mediaPeriodId)

    override fun disable() {
        renderer.disable()
        lines = null
        signs?.track(null)
    }

    /** The player's own: it looks at this to see whether the renderer still reads what it should */
    override fun getStream(): SampleStream? = renderer.stream.let { if (it is TimedSigns) it.stream else it }

    // (Kotlin's delegation leaves out Java's default methods)
    override fun release() = renderer.release()
    override fun setTimeline(timeline: Timeline) = renderer.setTimeline(timeline)
    override fun setPlaybackSpeed(currentPlaybackSpeed: Float, targetPlaybackSpeed: Float) = renderer.setPlaybackSpeed(currentPlaybackSpeed, targetPlaybackSpeed)
    override fun enableMayRenderStartOfStream() = renderer.enableMayRenderStartOfStream()
    override fun getDurationToProgressUs(positionUs: Long, elapsedRealtimeUs: Long) = renderer.getDurationToProgressUs(positionUs, elapsedRealtimeUs)
    override fun supportsResetPositionWithoutKeyFrameReset(positionUs: Long) = renderer.supportsResetPositionWithoutKeyFrameReset(positionUs)

    private companion object {
        /** The most lines read in one go: the player's sound and picture wait meanwhile */
        const val AT_ONCE = 64
        /** The picture on screen can be a frame later than the player's clock, and signs are drawn a frame early */
        const val AHEAD = 100_000L
        /** How long it may go on when the video doesn't play: a busy scene has a thousand lines */
        const val STOPPED_NS = 100_000_000L
    }
}

/**
 * Subtitles on their way to the renderer. An ASS line in a video file only learns here when it starts, and a sign that moves
 * has to know ([VeraSubtitleSigns.timed]).
 */
@OptIn(UnstableApi::class)
private class TimedSigns(
    val stream: SampleStream, private var format: Format?, private val offsetUs: Long, private val signs: VeraSignSink?,
) : SampleStream by stream {
    /** When the line read last starts, on the renderer's clock; none since a jump: [C.TIME_UNSET] */
    private var last = C.TIME_UNSET
    private var ended = false
    /** How often something came out of the stream */
    var reads = 0
        private set

    /** Whether there are more lines here, and some may have started by [now]. Only ASS files have that many. */
    fun late(now: Long) = isAss() && !ended && stream.isReady && (last == C.TIME_UNSET || last <= now)

    fun jumped() {
        last = C.TIME_UNSET
        ended = false
        signs?.jumped()
    }

    init {
        track()
    }

    // (a video file has its head here, apart from its lines)
    private fun track() = signs?.track(format?.takeIf { isAss() }?.initializationData?.getOrNull(1)?.let { String(it) })

    private val decoder = CueDecoder()
    private val encoder = CueEncoder()

    override fun readData(formatHolder: FormatHolder, buffer: DecoderInputBuffer, readFlags: Int): Int {
        val result = stream.readData(formatHolder, buffer, readFlags)
        if (result == C.RESULT_FORMAT_READ && formatHolder.format != format) {
            format = formatHolder.format
            track()
        }
        if (result != C.RESULT_NOTHING_READ) reads++
        val unread = readFlags and (SampleStream.FLAG_PEEK or SampleStream.FLAG_OMIT_SAMPLE_DATA) != 0
        if (result == C.RESULT_BUFFER_READ && !unread) {
            if (buffer.isEndOfStream) ended = true
            else if (isAss()) {
                last = buffer.timeUs + offsetUs
                fill(buffer)
            }
        }
        return result
    }

    // (or may be: a link that doesn't say what it is only shows once it's read)
    private fun isAss() = format?.let {
        it.sampleMimeType == MimeTypes.APPLICATION_MEDIA3_CUES && (it.codecs == MimeTypes.TEXT_SSA || it.codecs == VeraSubtitleClean.MIME_AUTO)
    } == true

    private fun fill(buffer: DecoderInputBuffer) {
        val data = buffer.data ?: return
        val lines = decoder.decode(buffer.timeUs, data.array(), data.arrayOffset(), data.position())
        var filled = false
        val cues = lines.cues.mapNotNull { cue ->
            val text = cue.text ?: return@mapNotNull cue
            val words = VeraSignLines.take(text, buffer.timeUs / 1000, lines.durationUs / 1000, signs)
            val timed = VeraSubtitleSigns.timed(words ?: text, buffer.timeUs / 1000) ?: words ?: return@mapNotNull cue
            filled = true
            // (a shape had no words)
            if (timed.isEmpty()) null else cue.buildUpon().setText(timed).build()
        }
        if (!filled) return
        val bytes = encoder.encode(cues, lines.durationUs)
        data.clear()
        buffer.ensureSpaceForWrite(bytes.size)
        buffer.data!!.put(bytes)
    }
}
