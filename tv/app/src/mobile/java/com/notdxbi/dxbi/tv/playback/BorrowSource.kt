package com.notdxbi.dxbi.tv.playback

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.source.MediaPeriod
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.SampleStream
import androidx.media3.exoplayer.source.TrackGroupArray
import androidx.media3.exoplayer.source.WrappingMediaSource
import androidx.media3.exoplayer.trackselection.ExoTrackSelection
import androidx.media3.exoplayer.upstream.Allocator

/**
 * The player's videos, with [track] as one more sound track of those made while it's set. How much is buffered stays the
 * video's own number: Media3 gives up on a player that says it has nothing and isn't loading, though it waits for this
 * sound. The track itself says when there's enough to go on.
 */
@OptIn(UnstableApi::class)
class BorrowSource(private val sources: MediaSource.Factory) : MediaSource.Factory by sources {
    @Volatile var track: BorrowTrack? = null

    override fun createMediaSource(item: MediaItem): MediaSource {
        val source = sources.createMediaSource(item)
        return Source(source, track ?: return source)
    }

    private class Source(source: MediaSource, private val track: BorrowTrack) : WrappingMediaSource(source) {
        override fun createPeriod(id: MediaSource.MediaPeriodId, allocator: Allocator, startPositionUs: Long): MediaPeriod =
            Period(super.createPeriod(id, allocator, startPositionUs), track)

        override fun releasePeriod(mediaPeriod: MediaPeriod) {
            (mediaPeriod as Period).leave()
            super.releasePeriod(mediaPeriod.inner)
        }
    }

    internal class Period(val inner: MediaPeriod, private val track: BorrowTrack) : MediaPeriod by inner {
        private val groups by lazy {
            val own = inner.trackGroups
            TrackGroupArray(*Array(own.length) { own[it] }, track.group)
        }
        private var plays = false

        override fun getTrackGroups(): TrackGroupArray = groups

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
            val mine = selections.indexOfFirst { it?.trackGroup == track.group }
            val theirs = Array(streams.size) { i -> streams[i].takeIf { it !is BorrowTrack.Stream } }
            val at = inner.selectTracks(Array(selections.size) { i -> selections[i].takeIf { i != mine } }, mayRetainStreamFlags, theirs, streamResetFlags, positionUs)
            for (i in streams.indices) {
                val had = streams[i] as? BorrowTrack.Stream
                if (i != mine) streams[i] = theirs[i]
                else if (had == null || !mayRetainStreamFlags[i]) {
                    streams[i] = track.Stream()
                    streamResetFlags[i] = true
                }
            }
            if (mine >= 0) { if (!plays || at != positionUs || streamResetFlags[mine]) track.go(at) } else if (plays) track.rest()
            plays = mine >= 0
            return at
        }

        fun leave() { if (plays) track.rest() }

        override fun seekToUs(positionUs: Long): Long = inner.seekToUs(positionUs).also { if (plays) track.go(it) }

        override fun readDiscontinuity(): Long = inner.readDiscontinuity().also { if (it != C.TIME_UNSET && plays) track.go(it) }
    }
}
