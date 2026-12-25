package com.notdxbi.dxbi.tv.playback

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.source.MediaPeriod
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.SampleStream
import androidx.media3.exoplayer.source.WrappingMediaSource
import androidx.media3.exoplayer.trackselection.ExoTrackSelection
import androidx.media3.exoplayer.upstream.Allocator

/**
 * Vera: whether the video loads again from where it is, because a subtitle track in it was turned on. (A track that wasn't
 * playing wasn't loaded, so its words are missing from everything [ahead]. A video that is only [starting] doesn't for the
 * second it has by then, so it doesn't start later. vera/proofs/SubtitleReloadSpec.lean)
 */
internal fun veraReload(own: Boolean, starting: Boolean, now: Long, ahead: Long): Boolean =
    own && (ahead == C.TIME_END_OF_SOURCE || now + (if (starting) 1_000_000 else 0) < ahead)

/**
 * Vera: subtitles that come back when they are turned on again, and when another language is picked. Media3 1.9.4 with
 * `setLoadOnlySelectedTracks` keeps what is loaded as long as the picture and the sound have it, and then nothing is said
 * until that part (up to 90 seconds) is over.
 */
@OptIn(UnstableApi::class)
internal class VeraTextReload(private val sources: MediaSource.Factory, private val onReload: () -> Unit) : MediaSource.Factory by sources {
    override fun createMediaSource(item: MediaItem): MediaSource =
        Source(sources.createMediaSource(item), files = item.localConfiguration?.subtitleConfigurations.orEmpty().isNotEmpty(), onReload)

    private class Source(source: MediaSource, private val files: Boolean, private val onReload: () -> Unit) : WrappingMediaSource(source) {
        override fun createPeriod(id: MediaSource.MediaPeriodId, allocator: Allocator, startPositionUs: Long): MediaPeriod =
            Period(super.createPeriod(id, allocator, startPositionUs), files, onReload)

        override fun releasePeriod(mediaPeriod: MediaPeriod) = super.releasePeriod((mediaPeriod as Period).inner)
    }

    /** [files]: the video has subtitle files next to it, and then Media3 starts the ids of the video's own tracks with "0:".
     *  [onReload] is told on the player's thread. */
    internal class Period(
        val inner: MediaPeriod,
        private val files: Boolean,
        private val onReload: () -> Unit,
        private val isText: (ExoTrackSelection) -> Boolean = { it.trackGroup.type == C.TRACK_TYPE_TEXT },
    ) : MediaPeriod by inner {
        private var startUs = C.TIME_UNSET // (where the first choice of tracks was)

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
            val own = selections.indices.any { i ->
                val picked = selections[i] ?: return@any false
                isText(picked) && (streams[i] == null || !mayRetainStreamFlags[i]) &&
                    (!files || picked.selectedFormat.id.orEmpty().startsWith("0:"))
            }
            // (nothing is loaded for a time before the video, so this clears what is. The choice of tracks below then sets
            // the time it loads from)
            if (startUs == C.TIME_UNSET) {
                startUs = positionUs
            } else if (veraReload(own, starting = positionUs == startUs, positionUs, inner.bufferedPositionUs)) {
                onReload()
                inner.seekToUs(NOWHERE)
            }
            return inner.selectTracks(selections, mayRetainStreamFlags, streams, streamResetFlags, positionUs)
        }
    }

    private companion object {
        const val NOWHERE = -86_400_000_000L // (a day before the video)
    }
}
