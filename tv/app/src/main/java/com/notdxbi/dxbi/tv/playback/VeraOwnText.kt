package com.notdxbi.dxbi.tv.playback

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.ParsableByteArray
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import androidx.media3.decoder.DecoderInputBuffer
import androidx.media3.exoplayer.FormatHolder
import androidx.media3.exoplayer.source.MediaPeriod
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.SampleStream
import androidx.media3.exoplayer.source.WrappingMediaSource
import androidx.media3.exoplayer.trackselection.ExoTrackSelection
import androidx.media3.exoplayer.upstream.Allocator
import androidx.media3.extractor.Extractor
import androidx.media3.extractor.ExtractorOutput
import androidx.media3.extractor.ForwardingExtractor
import androidx.media3.extractor.ForwardingExtractorOutput
import androidx.media3.extractor.ForwardingTrackOutput
import androidx.media3.extractor.TrackOutput
import androidx.media3.extractor.text.CueDecoder

/**
 * Vera: the subtitles inside a video file come from [VeraTextTracks] and not from the player's own buffer. Turning them on,
 * or changing the language, then shows the line being said at once, and the picture and sound go on. By itself Media3
 * has nothing of a track that was off for the part that is loaded (up to 90 seconds), and only shows a line that starts
 * later.
 */
@OptIn(UnstableApi::class)
class VeraOwnText(
    private val sources: MediaSource.Factory, private val extractors: VeraExtractors, private val onReload: () -> Unit,
) : MediaSource.Factory by sources {
    @Volatile
    private var ready = false

    /** Whether the subtitle turned on last came from here, so nothing has to be done to show it (asked once) */
    fun tookReady(): Boolean = ready.also { ready = false }

    override fun createMediaSource(item: MediaItem): MediaSource {
        val source = sources.createMediaSource(item)
        val local = item.localConfiguration ?: return source
        // (HLS and DASH have their subtitles in parts of their own)
        if (Util.inferContentTypeForUriAndMimeType(local.uri, local.mimeType) != C.CONTENT_TYPE_OTHER) return source
        return Source(source, files = local.subtitleConfigurations.isNotEmpty())
    }

    private inner class Source(source: MediaSource, private val files: Boolean) : WrappingMediaSource(source) {
        override fun createPeriod(id: MediaSource.MediaPeriodId, allocator: Allocator, startPositionUs: Long): MediaPeriod {
            val tracks = VeraTextTracks(minOf(MOST.toLong(), Runtime.getRuntime().maxMemory() / 12).toInt())
            extractors.tracks = tracks
            return Period(super.createPeriod(id, allocator, startPositionUs), tracks, files, { ready = it }, onReload)
        }

        override fun releasePeriod(mediaPeriod: MediaPeriod) = super.releasePeriod((mediaPeriod as Period).inner)
    }

    /** [files]: the video has subtitle files next to it, and then Media3 starts the ids of the video's own tracks with "0:" */
    internal class Period(
        val inner: MediaPeriod,
        private val tracks: VeraTextTracks,
        private val files: Boolean,
        private val onReady: (Boolean) -> Unit,
        private val onReload: () -> Unit,
        private val isText: (ExoTrackSelection) -> Boolean = { it.trackGroup.type == C.TRACK_TYPE_TEXT },
    ) : MediaPeriod by inner {
        private var first = true
        /** One of the player's own, which knows when loading has failed */
        private var other: SampleStream? = null

        override fun prepare(callback: MediaPeriod.Callback, positionUs: Long) = inner.prepare(object : MediaPeriod.Callback {
            override fun onPrepared(mediaPeriod: MediaPeriod) = callback.onPrepared(this@Period)
            override fun onContinueLoadingRequested(source: MediaPeriod) = callback.onContinueLoadingRequested(this@Period)
        }, positionUs)

        override fun selectTracks(
            selections: Array<out ExoTrackSelection?>,
            mayRetainStreamFlags: BooleanArray,
            streams: Array<SampleStream?>,
            streamResetFlags: BooleanArray,
            positionUs: Long,
        ): Long {
            // (as they were: one of the inner period's that makes way for one from here has to be turned off there)
            val theirs = Array(streams.size) { i -> streams[i].takeIf { it !is Lines } }
            var reload = false
            for (i in selections.indices) {
                val picked = selections[i]
                if (picked != null && streams[i] != null && mayRetainStreamFlags[i]) continue
                (streams[i] as? Lines)?.let {
                    tracks.close(it.id)
                    streams[i] = null
                }
                if (picked == null || !isText(picked)) continue
                val format = picked.selectedFormat
                val id = format.id.orEmpty().let { if (!files) it else if (it.startsWith(OWN)) it.removePrefix(OWN) else null }
                if (!first) onReady(id != null)
                if (id == null) continue
                val whole = tracks.open(id, positionUs)
                if (whole != null) {
                    streams[i] = Lines(id, format)
                    streamResetFlags[i] = true
                }
                // (a kind whose lines don't come here is Media3's to show, and that has none for what is loaded)
                if (!first && whole != true) reload = true
            }
            first = false

            var at = inner.selectTracks(
                Array(selections.size) { i -> selections[i].takeIf { streams[i] !is Lines } }, mayRetainStreamFlags, theirs, streamResetFlags, positionUs,
            )
            if (reload) {
                onReload()
                // (nothing is loaded for a time before the video, so this clears what is)
                inner.seekToUs(NOWHERE)
                at = inner.seekToUs(at)
                for (i in theirs.indices) if (theirs[i] != null) streamResetFlags[i] = true
            }
            for (i in streams.indices) if (streams[i] !is Lines) streams[i] = theirs[i]
            other = theirs.firstOrNull { it != null }
            if (at != positionUs) tracks.jump(at)
            return at
        }

        override fun seekToUs(positionUs: Long): Long = inner.seekToUs(positionUs).also(tracks::jump)

        /** The video starts over when a server lost it and can't go on from there: a jump the player doesn't ask for */
        override fun readDiscontinuity(): Long = inner.readDiscontinuity().also { if (it != C.TIME_UNSET) tracks.jump(it) }

        override fun discardBuffer(positionUs: Long, toKeyframe: Boolean) {
            inner.discardBuffer(positionUs, toKeyframe)
            tracks.passed(positionUs)
        }

        /** What the player reads a subtitle from */
        internal inner class Lines(val id: String, private val format: Format) : SampleStream {
            private var told = false

            // (asked before the lines are: the last ones are here by then)
            private fun allLoaded() = inner.bufferedPositionUs == C.TIME_END_OF_SOURCE

            override fun isReady(): Boolean = allLoaded() || tracks.next(id, keep = true) != null

            override fun maybeThrowError() {
                other?.maybeThrowError()
            }

            override fun readData(formatHolder: FormatHolder, buffer: DecoderInputBuffer, readFlags: Int): Int {
                if (!told || readFlags and SampleStream.FLAG_REQUIRE_FORMAT != 0) {
                    formatHolder.format = format
                    told = true
                    return C.RESULT_FORMAT_READ
                }
                val all = allLoaded()
                val line = tracks.next(id, keep = readFlags and SampleStream.FLAG_PEEK != 0)
                if (line == null) {
                    if (!all) return C.RESULT_NOTHING_READ
                    buffer.setFlags(C.BUFFER_FLAG_END_OF_STREAM)
                    return C.RESULT_BUFFER_READ
                }
                buffer.setFlags(C.BUFFER_FLAG_KEY_FRAME)
                buffer.timeUs = line.start
                if (readFlags and SampleStream.FLAG_OMIT_SAMPLE_DATA == 0) {
                    buffer.ensureSpaceForWrite(line.data.size)
                    buffer.data!!.put(line.data)
                }
                return C.RESULT_BUFFER_READ
            }

            override fun skipData(positionUs: Long): Int = 0
        }
    }

    private companion object {
        const val OWN = "0:"
        const val NOWHERE = -86_400_000_000L // (a day before the video)
        const val MOST = 24 shl 20
    }
}

/** Vera: a file's reader that also hands every subtitle line to [tracks] */
@OptIn(UnstableApi::class)
internal class VeraTextTap(reader: Extractor, private val tracks: VeraTextTracks) : ForwardingExtractor(reader) {
    override fun init(output: ExtractorOutput) = super.init(object : ForwardingExtractorOutput(output) {
        override fun track(id: Int, type: Int): TrackOutput = super.track(id, type).let { if (type == C.TRACK_TYPE_TEXT) Tap(it, tracks) else it }
    })

    override fun seek(position: Long, timeUs: Long) {
        tracks.begin(timeUs)
        super.seek(position, timeUs)
    }

    private class Tap(output: TrackOutput, private val tracks: VeraTextTracks) : ForwardingTrackOutput(output) {
        private val decoder = CueDecoder()
        private var id: String? = null
        private var pictures = false
        private var data = ByteArray(0)

        override fun format(format: Format) {
            id = format.id?.takeIf { format.sampleMimeType == MimeTypes.APPLICATION_MEDIA3_CUES }?.also(tracks::has)
            // (these mostly have no end, and reading one unpacks the picture)
            pictures = format.codecs in PICTURES
            super.format(format)
        }

        // (Media3 hands over a line it has read in one piece)
        override fun sampleData(data: ParsableByteArray, length: Int) = sampleData(data, length, TrackOutput.SAMPLE_DATA_PART_MAIN)

        override fun sampleData(data: ParsableByteArray, length: Int, sampleDataPart: Int) {
            if (id != null) this.data = data.data.copyOfRange(data.position, data.position + length)
            super.sampleData(data, length, sampleDataPart)
        }

        override fun sampleMetadata(timeUs: Long, flags: Int, size: Int, offset: Int, cryptoData: TrackOutput.CryptoData?) {
            id?.let { tracks.add(it, timeUs, end(timeUs), data) }
            super.sampleMetadata(timeUs, flags, size, offset, cryptoData)
        }

        private fun end(start: Long): Long {
            if (pictures) return C.TIME_UNSET
            val lasts = decoder.decode(start, data, 0, data.size).durationUs
            return if (lasts == C.TIME_UNSET) C.TIME_UNSET else start + lasts
        }
    }

    private companion object {
        val PICTURES = setOf(MimeTypes.APPLICATION_PGS, MimeTypes.APPLICATION_VOBSUB, MimeTypes.APPLICATION_DVBSUBS)
    }
}
