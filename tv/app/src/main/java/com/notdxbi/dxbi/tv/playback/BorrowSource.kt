package com.notdxbi.dxbi.tv.playback

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.TrackGroup
import androidx.media3.common.util.UnstableApi
import androidx.media3.decoder.DecoderInputBuffer
import androidx.media3.decoder.ffmpeg.FfmpegLibrary
import androidx.media3.exoplayer.FormatHolder
import androidx.media3.exoplayer.source.MediaPeriod
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.SampleStream
import androidx.media3.exoplayer.source.TrackGroupArray
import androidx.media3.exoplayer.source.WrappingMediaSource
import androidx.media3.exoplayer.trackselection.ExoTrackSelection
import androidx.media3.exoplayer.upstream.Allocator

/**
 * The player's videos, with pre-registered standby sound slots (`VeraStandbySlots.borrowSlotGroups`) so
 * activating or switching a borrowed [BorrowTrack] happens via `TrackSelectionOverride` without recreating
 * the `MediaPeriod` or flushing the buffered video (`AudioKeptSpec.lean`). How much is buffered stays the
 * video's own number: Media3 gives up on a player that says it has nothing and isn't loading, though it
 * waits for this sound. The track itself says when there's enough to go on.
 */
@OptIn(UnstableApi::class)
class BorrowSource(
    private val sources: MediaSource.Factory,
    val hasFfmpeg: Boolean = FfmpegLibrary.isAvailable(),
) : MediaSource.Factory by sources {
    val standbyGroups: List<TrackGroup> = VeraStandbySlots.borrowSlotGroups(hasFfmpeg)
    private val groupById: Map<String, TrackGroup> = standbyGroups.associateBy { it.id }

    private val slots = HashMap<String, BorrowTrack>(4)

    /** Moves the borrowed sound the player reads */
    val shift = BorrowShift()

    @Volatile
    var track: BorrowTrack? = null

    @Volatile
    var activeSlotId: String? = null
        private set

    /** Binds [new] to the next alternating standby slot for the target renderer family and returns its [TrackGroup]. */
    @Synchronized
    fun activate(new: BorrowTrack, useFfmpeg: Boolean): TrackGroup {
        val pair = if (useFfmpeg && hasFfmpeg) VeraStandbySlots.BORROW_FF_IDS else VeraStandbySlots.BORROW_MC_IDS
        val nextId = VeraStandbySlots.nextSlot(activeSlotId, pair)
        slots[nextId] = new
        activeSlotId = nextId
        track = new
        return groupById.getValue(nextId)
    }

    @Synchronized
    fun clear() {
        slots.clear()
        activeSlotId = null
        track = null
    }

    /** Real display format for the active standby borrow slot; null for inactive standby slots (hiding them from menus). */
    @Synchronized
    fun formatFor(slotId: String): Format? =
        if (slotId == activeSlotId) slots[slotId]?.format else null

    @Synchronized
    internal fun activeFor(slotId: String): BorrowTrack? =
        slots[slotId]?.takeIf { !it.isClosed }

    override fun createMediaSource(item: MediaItem): MediaSource =
        Source(sources.createMediaSource(item))

    private inner class Source(source: MediaSource) : WrappingMediaSource(source) {
        override fun createPeriod(id: MediaSource.MediaPeriodId, allocator: Allocator, startPositionUs: Long): MediaPeriod =
            Period(super.createPeriod(id, allocator, startPositionUs), standbyGroups, ::activeFor) { shift.track = it }

        override fun releasePeriod(mediaPeriod: MediaPeriod) {
            (mediaPeriod as Period).leave()
            super.releasePeriod(mediaPeriod.inner)
        }
    }

    internal class Period(
        val inner: MediaPeriod,
        private val standbyGroups: List<TrackGroup>,
        private val activeFor: (String) -> BorrowTrack?,
        /** The borrowed sound the player reads from now on, on its own thread; null: none */
        private val reads: (BorrowTrack?) -> Unit = {},
    ) : MediaPeriod by inner {
        private val groups by lazy {
            val own = inner.trackGroups
            TrackGroupArray(*Array(own.length) { own[it] }, *standbyGroups.toTypedArray())
        }
        private var playingTrack: BorrowTrack? = null
        private var playingSlotId: String? = null

        override fun getTrackGroups(): TrackGroupArray = groups

        override fun prepare(callback: MediaPeriod.Callback, positionUs: Long) = inner.prepare(object : MediaPeriod.Callback {
            override fun onPrepared(mediaPeriod: MediaPeriod) = callback.onPrepared(this@Period)
            override fun onContinueLoadingRequested(source: MediaPeriod) = callback.onContinueLoadingRequested(this@Period)
        }, positionUs)

        private fun isBorrowStream(s: SampleStream?): Boolean = s is BorrowTrack.Stream || s is EmptyStream

        override fun selectTracks(
            selections: Array<out ExoTrackSelection?>,
            mayRetainStreamFlags: BooleanArray,
            streams: Array<SampleStream?>,
            streamResetFlags: BooleanArray,
            positionUs: Long,
        ): Long {
            val mine = selections.indexOfFirst { it != null && VeraStandbySlots.isBorrowSlot(it.trackGroup.id) }
            val slotId = if (mine >= 0) selections[mine]!!.trackGroup.id else null
            val active = slotId?.let(activeFor)
            val theirs = Array(streams.size) { i -> streams[i].takeIf { !isBorrowStream(it) } }
            val at = inner.selectTracks(
                Array(selections.size) { i -> selections[i].takeIf { i != mine } },
                mayRetainStreamFlags,
                theirs,
                streamResetFlags,
                positionUs,
            )
            for (i in streams.indices) {
                if (i != mine) {
                    streams[i] = theirs[i]
                    continue
                }
                val keep = streams[i] is BorrowTrack.Stream && mayRetainStreamFlags[i] && playingTrack === active && playingSlotId == slotId
                if (!keep) {
                    streams[i] = active?.Stream() ?: EmptyStream(selections[i]!!.selectedFormat)
                    streamResetFlags[i] = true
                }
            }
            val old = playingTrack
            if (old != null && old !== active) old.rest()
            if (mine >= 0 && active != null) {
                if (old !== active || playingSlotId != slotId || at != positionUs || streamResetFlags[mine]) active.go(at)
                playingTrack = active
                playingSlotId = slotId
            } else {
                playingTrack = null
                playingSlotId = null
            }
            reads(playingTrack)
            return at
        }

        fun leave() {
            playingTrack?.rest()
            playingTrack = null
            playingSlotId = null
            reads(null)
        }

        override fun seekToUs(positionUs: Long): Long = inner.seekToUs(positionUs).also { playingTrack?.seek(it) }

        override fun readDiscontinuity(): Long = inner.readDiscontinuity().also { if (it != C.TIME_UNSET) playingTrack?.seek(it) }

        private class EmptyStream(private val format: Format) : SampleStream {
            private var told = false
            override fun isReady(): Boolean = true
            override fun maybeThrowError() = Unit
            override fun readData(formatHolder: FormatHolder, buffer: DecoderInputBuffer, readFlags: Int): Int {
                if (!told || readFlags and SampleStream.FLAG_REQUIRE_FORMAT != 0) {
                    formatHolder.format = format
                    told = true
                    return C.RESULT_FORMAT_READ
                }
                buffer.setFlags(C.BUFFER_FLAG_END_OF_STREAM)
                return C.RESULT_BUFFER_READ
            }
            override fun skipData(positionUs: Long): Int = 0
        }
    }
}
