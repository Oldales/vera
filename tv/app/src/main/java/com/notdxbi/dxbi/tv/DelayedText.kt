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
import com.notdxbi.dxbi.tv.playback.VeraSubtitleSigns

/**
 * The subtitle renderer, told the position [delayUs] earlier: subtitle sync (positive = later). What it reads goes through
 * [TimedSigns] first.
 */
@OptIn(UnstableApi::class)
class DelayedText(private val renderer: Renderer, private val delayUs: () -> Long) : Renderer by renderer {
    override fun render(positionUs: Long, elapsedRealtimeUs: Long) = renderer.render(positionUs - delayUs(), elapsedRealtimeUs)

    override fun enable(
        configuration: RendererConfiguration, formats: Array<Format>, stream: SampleStream, positionUs: Long, joining: Boolean,
        mayRenderStartOfStream: Boolean, startPositionUs: Long, offsetUs: Long, mediaPeriodId: MediaPeriodId,
    ) = renderer.enable(
        configuration, formats, TimedSigns(stream, formats.firstOrNull()), positionUs, joining, mayRenderStartOfStream, startPositionUs, offsetUs, mediaPeriodId,
    )

    override fun replaceStream(
        formats: Array<Format>, stream: SampleStream, startPositionUs: Long, offsetUs: Long, mediaPeriodId: MediaPeriodId,
    ) = renderer.replaceStream(formats, TimedSigns(stream, formats.firstOrNull()), startPositionUs, offsetUs, mediaPeriodId)

    /** The player's own: it looks at this to see whether the renderer still reads what it should */
    override fun getStream(): SampleStream? = renderer.stream.let { if (it is TimedSigns) it.stream else it }

    // (Kotlin's delegation leaves out Java's default methods)
    override fun release() = renderer.release()
    override fun setTimeline(timeline: Timeline) = renderer.setTimeline(timeline)
    override fun setPlaybackSpeed(currentPlaybackSpeed: Float, targetPlaybackSpeed: Float) = renderer.setPlaybackSpeed(currentPlaybackSpeed, targetPlaybackSpeed)
    override fun enableMayRenderStartOfStream() = renderer.enableMayRenderStartOfStream()
    override fun getDurationToProgressUs(positionUs: Long, elapsedRealtimeUs: Long) = renderer.getDurationToProgressUs(positionUs, elapsedRealtimeUs)
    override fun supportsResetPositionWithoutKeyFrameReset(positionUs: Long) = renderer.supportsResetPositionWithoutKeyFrameReset(positionUs)
}

/**
 * Subtitles on their way to the renderer. An ASS line in a video file only learns here when it starts, and a sign that moves
 * has to know ([VeraSubtitleSigns.timed]).
 */
@OptIn(UnstableApi::class)
private class TimedSigns(val stream: SampleStream, private var format: Format?) : SampleStream by stream {
    private val decoder = CueDecoder()
    private val encoder = CueEncoder()

    override fun readData(formatHolder: FormatHolder, buffer: DecoderInputBuffer, readFlags: Int): Int {
        val result = stream.readData(formatHolder, buffer, readFlags)
        if (result == C.RESULT_FORMAT_READ) format = formatHolder.format
        val unread = readFlags and (SampleStream.FLAG_PEEK or SampleStream.FLAG_OMIT_SAMPLE_DATA) != 0
        if (result == C.RESULT_BUFFER_READ && !unread && !buffer.isEndOfStream && isAss()) fill(buffer)
        return result
    }

    private fun isAss() = format?.let { it.sampleMimeType == MimeTypes.APPLICATION_MEDIA3_CUES && it.codecs == MimeTypes.TEXT_SSA } == true

    private fun fill(buffer: DecoderInputBuffer) {
        val data = buffer.data ?: return
        val lines = decoder.decode(buffer.timeUs, data.array(), data.arrayOffset(), data.position())
        var filled = false
        val cues = lines.cues.map { cue ->
            val text = cue.text?.let { VeraSubtitleSigns.timed(it, buffer.timeUs / 1000) } ?: return@map cue
            filled = true
            cue.buildUpon().setText(text).build()
        }
        if (!filled) return
        val bytes = encoder.encode(cues, lines.durationUs)
        data.clear()
        buffer.ensureSpaceForWrite(bytes.size)
        buffer.data!!.put(bytes)
    }
}
