package com.notdxbi.dxbi.tv.playback

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.DataReader
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.TrackGroup
import androidx.media3.common.util.ParsableByteArray
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import androidx.media3.decoder.DecoderInputBuffer
import androidx.media3.exoplayer.FormatHolder
import androidx.media3.exoplayer.LoadingInfo
import androidx.media3.exoplayer.SeekParameters
import androidx.media3.exoplayer.source.MediaPeriod
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.SampleStream
import androidx.media3.exoplayer.source.TrackGroupArray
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
import androidx.media3.extractor.text.SubtitleParser
import com.notdxbi.dxbi.tv.LateSubtitle

/**
 * Vera: subtitle lines the player reads from here, so they can be read again from another place on their own: neither the
 * picture nor the sound has to move for it ([com.notdxbi.dxbi.tv.DelayedText], `SubtitleKeptSpec.lean`).
 */
@OptIn(UnstableApi::class)
internal interface VeraTextLines : SampleStream {
    /** How much later than their file says the subtitles showed when this was last put somewhere */
    val delayUs: Long

    /** Which file they're from, for one next to the video: its slot has another one later */
    val file: String? get() = null

    /** Goes on from the lines showing at [toUs], on the subtitles' own clock: the video's place less [delayUs] */
    fun move(toUs: Long, delayUs: Long)
}

/**
 * Vera: the subtitle files next to a video (an addon's or the stream's, there from the start or come later), served through
 * two alternating standby text slots (`VeraStandbySlots.TEXT_IDS`). [VeraTextSwitch] reads a picked one and activates the
 * next slot via `TrackSelectionOverride` without rebuilding the player's `MediaItem`.
 */
@OptIn(UnstableApi::class)
class VeraLateSubs {
    val groups: List<TrackGroup> = VeraStandbySlots.textSlotGroups()
    private val groupById: Map<String, TrackGroup> = groups.associateBy { it.id }

    private class Entry(val sub: LateSubtitle, val cues: List<VeraSubtitleFile.EncodedCue>)

    private val slots = HashMap<String, Entry>(2)

    @Volatile
    var activeSlotId: String? = null
        private set

    @Synchronized
    internal fun activate(sub: LateSubtitle, cues: List<VeraSubtitleFile.EncodedCue>): TrackGroup {
        // (one that is there already stays in its slot, and the other slot keeps its file)
        val nextId = slots.entries.firstOrNull { it.value.sub.url == sub.url && it.value.cues === cues }?.key
            ?: VeraStandbySlots.nextSlot(activeSlotId, VeraStandbySlots.TEXT_IDS)
        slots[nextId] = Entry(sub, cues)
        activeSlotId = nextId
        return groupById.getValue(nextId)
    }

    /** The file in this slot, also while the player is still on its way to the other one; null for a track that is no slot */
    @Synchronized
    fun subtitleIn(slotId: String?): LateSubtitle? = slots[slotId]?.sub

    /** The lines of [sub], when one of the slots still has them */
    @Synchronized
    internal fun cuesOf(sub: LateSubtitle): List<VeraSubtitleFile.EncodedCue>? = slots.values.firstOrNull { it.sub.url == sub.url }?.cues

    /** Real display format for the active standby text slot; null for inactive standby slots (hiding them from menus). */
    @Synchronized
    fun formatFor(slotId: String): Format? {
        if (slotId != activeSlotId) return null
        return formatIn(slotId)
    }

    @Synchronized
    internal fun formatIn(slotId: String): Format? {
        val sub = slots[slotId]?.sub ?: return null
        return Format.Builder()
            .setId(VeraSubtitles.lateId(sub))
            .setSampleMimeType(MimeTypes.APPLICATION_MEDIA3_CUES)
            // (as Media3 says it of a file it reads itself: signs are only looked for in an ASS file)
            .setCodecs(sub.mimeType ?: VeraSubtitleClean.subtitleMime(sub.url))
            .setLanguage(sub.lang.ifEmpty { null })
            .setLabel(sub.label.ifEmpty { sub.lang.ifEmpty { null } })
            .build()
    }

    @Synchronized
    internal fun cuesFor(slotId: String): List<VeraSubtitleFile.EncodedCue> = slots[slotId]?.cues.orEmpty()

    /** Those are gone for good */
    @Synchronized
    fun forget(which: (LateSubtitle) -> Boolean) {
        slots.values.removeAll { which(it.sub) }
        if (activeSlotId !in slots) activeSlotId = null
    }

    @Synchronized
    internal fun clear() {
        slots.clear()
        activeSlotId = null
    }
}

/**
 * Vera: the subtitles and audio tracks inside a progressive video file come from [VeraTextTracks] and
 * [VeraAudioTracks] rather than Media3's unselected-discarding buffer. Turning subtitles on or switching
 * between the file's own audio tracks (or back from borrowed audio) then happens at once without
 * cancelling the HTTP connection or flushing buffered video (`SubtitleKeptSpec.lean`, `AudioKeptSpec.lean`).
 * Also hosts reload-free standby slots for addons' subtitles ([VeraLateSubs]).
 * [delayUs]: how much later than their files say the viewer wants subtitles. Every place they're read from counts it.
 */
@OptIn(UnstableApi::class)
class VeraOwnText(
    private val sources: MediaSource.Factory,
    private val extractors: VeraExtractors,
    private val audioBudgetBytes: Int = defaultAudioBudget(),
    private val activeAudioBudgetBytes: Int = defaultActiveAudioBudget(),
    private val requireMultipleAudio: Boolean = false,
    private val lateSubs: VeraLateSubs? = null,
    private val delayUs: () -> Long = { 0L },
    private val mayReloadText: () -> Boolean = { true },
    private val onReload: () -> Unit,
) : MediaSource.Factory by sources {
    /** The video plays, or will as soon as it can: the player then draws all the time, and paused only about once a second */
    @Volatile
    var playing = false

    @Volatile
    private var files = false

    /** The replay can only show an own track whose lines the extractor is keeping. */
    internal fun keepsText(rawId: String?): Boolean =
        rawId?.let { ownTrackId(it, files) }?.let { extractors.tracks?.keeps(it) } == true

    /** The sound tracks of the video that loads now */
    internal val sound: VeraAudioTracks? get() = extractors.audio

    override fun createMediaSource(item: MediaItem): MediaSource {
        val source = sources.createMediaSource(item)
        if (!hosts(item)) return PartsSource(source)
        return Source(source, files = item.localConfiguration!!.subtitleConfigurations.isNotEmpty())
    }

    private inner class Source(source: MediaSource, private val files: Boolean) : WrappingMediaSource(source) {
        override fun createPeriod(id: MediaSource.MediaPeriodId, allocator: Allocator, startPositionUs: Long): MediaPeriod {
            val tracks = VeraTextTracks(minOf(MOST.toLong(), Runtime.getRuntime().maxMemory() / 12).toInt(), playing = { playing })
            val audio = if (audioBudgetBytes > 0) VeraAudioTracks(audioBudgetBytes, activeAudioBudgetBytes) else null
            extractors.tracks = tracks
            extractors.audio = audio
            this@VeraOwnText.files = files
            return Period(
                inner = super.createPeriod(id, allocator, startPositionUs),
                tracks = tracks,
                files = files,
                onReload = onReload,
                audio = audio,
                requireMultipleAudio = requireMultipleAudio,
                lateSubs = lateSubs,
                delayUs = delayUs,
                mayReloadText = mayReloadText,
            )
        }

        override fun releasePeriod(mediaPeriod: MediaPeriod) = super.releasePeriod((mediaPeriod as Period).inner)
    }

    /** A video in parts (HLS, DASH): its tracks are Media3's own, and only where a jump lands is Vera's */
    private class PartsSource(source: MediaSource) : WrappingMediaSource(source) {
        override fun createPeriod(id: MediaSource.MediaPeriodId, allocator: Allocator, startPositionUs: Long): MediaPeriod =
            PartsPeriod(super.createPeriod(id, allocator, startPositionUs))

        override fun releasePeriod(mediaPeriod: MediaPeriod) = super.releasePeriod((mediaPeriod as PartsPeriod).inner)
    }

    /** Media3 knows only where a part starts, and of an HLS list that doesn't promise a keyframe there, only the one before */
    private class PartsPeriod(val inner: MediaPeriod) : MediaPeriod by inner {
        // (the player knows this period, not the one inside)
        override fun prepare(callback: MediaPeriod.Callback, positionUs: Long) = inner.prepare(object : MediaPeriod.Callback {
            override fun onPrepared(mediaPeriod: MediaPeriod) = callback.onPrepared(this@PartsPeriod)
            override fun onContinueLoadingRequested(source: MediaPeriod) = callback.onContinueLoadingRequested(this@PartsPeriod)
        }, positionUs)

        // (`by` leaves out what has a default in Java)
        override fun getStreamKeys(trackSelections: List<ExoTrackSelection>) = inner.getStreamKeys(trackSelections)

        override fun getAdjustedSeekPositionUs(positionUs: Long, seekParameters: SeekParameters): Long =
            VeraSeekMode.landing(positionUs, seekParameters) { inner.getAdjustedSeekPositionUs(positionUs, it) }
    }

    /** [files]: the video has subtitle files next to it, and then Media3 starts the ids of the video's own tracks with "0:" */
    internal class Period(
        val inner: MediaPeriod,
        private val tracks: VeraTextTracks,
        private val files: Boolean,
        private val onReload: () -> Unit,
        private val audio: VeraAudioTracks? = null,
        private val requireMultipleAudio: Boolean = false,
        private val lateSubs: VeraLateSubs? = null,
        private val delayUs: () -> Long = { 0L },
        private val mayReloadText: () -> Boolean = { true },
        private val isAudio: (ExoTrackSelection) -> Boolean = { it.trackGroup.type == C.TRACK_TYPE_AUDIO },
        private val isText: (ExoTrackSelection) -> Boolean = { it.trackGroup.type == C.TRACK_TYPE_TEXT },
    ) : MediaPeriod by inner {
        private var first = true
        /** One of the player's own, which knows when loading has failed */
        private var other: SampleStream? = null
        /** Currently active own-audio track id served by [AudioStream], or null when Media3/BorrowSource owns audio */
        private var activeAudioId: String? = null
        /** The subtitles that are on and come from here */
        private val activeText = ArrayList<VeraTextLines>(1)
        private var periodCallback: MediaPeriod.Callback? = null
        private var loadPaused = false

        private val groupsWithLate by lazy {
            val own = inner.trackGroups
            val extra = lateSubs?.groups.orEmpty()
            if (extra.isEmpty()) own
            else TrackGroupArray(*Array(own.length) { own[it] }, *extra.toTypedArray())
        }

        override fun getTrackGroups(): TrackGroupArray =
            if (lateSubs == null) inner.trackGroups else groupsWithLate

        override fun prepare(callback: MediaPeriod.Callback, positionUs: Long) {
            periodCallback = callback
            inner.prepare(object : MediaPeriod.Callback {
                override fun onPrepared(mediaPeriod: MediaPeriod) = callback.onPrepared(this@Period)
                override fun onContinueLoadingRequested(source: MediaPeriod) = callback.onContinueLoadingRequested(this@Period)
            }, positionUs)
        }

        private fun isOurs(stream: SampleStream?): Boolean =
            stream is VeraTextLines || stream is AudioStream

        /** The video went to [atUs]: the subtitles go along, by the viewer's timing */
        private fun jumpText(atUs: Long) {
            val delay = delayUs()
            activeText.forEach { it.move(atUs - delay, delay) }
        }

        override fun selectTracks(
            selections: Array<out ExoTrackSelection?>,
            mayRetainStreamFlags: BooleanArray,
            streams: Array<SampleStream?>,
            streamResetFlags: BooleanArray,
            positionUs: Long,
        ): Long {
            // (as they were: one of the inner period's that makes way for one from here has to be turned off there)
            val theirs = Array(streams.size) { i -> streams[i].takeIf { !isOurs(it) } }
            val hasVideo = audio != null && selections.any { it != null && !isText(it) && !isAudio(it) }
            if (requireMultipleAudio && audio != null && audio.trackCount() <= 1) audio.disable()
            val useOwnAudio = audio != null && hasVideo && (!requireMultipleAudio || audio.trackCount() > 1)
            var reload = false
            val delay = delayUs()
            val textUs = positionUs - delay
            for (i in selections.indices) {
                val picked = selections[i]
                if (picked != null && streams[i] != null && mayRetainStreamFlags[i]) continue
                when (val old = streams[i]) {
                    is Lines -> {
                        tracks.close(old.id)
                        activeText.remove(old)
                        streams[i] = null
                    }
                    is AudioStream -> {
                        audio?.close(old.id)
                        if (activeAudioId == old.id) activeAudioId = null
                        streams[i] = null
                    }
                    is LateStream -> {
                        activeText.remove(old)
                        streams[i] = null
                    }
                }
                if (picked == null) continue
                val format = picked.selectedFormat
                if (isText(picked)) {
                    val rawId = format.id.orEmpty()
                    if (lateSubs != null && VeraStandbySlots.isTextSlot(rawId)) {
                        val ls = LateStream(rawId, lateSubs.formatIn(rawId) ?: format, lateSubs.cuesFor(rawId), textUs, delay)
                        activeText += ls
                        streams[i] = ls
                        streamResetFlags[i] = true
                        continue
                    }
                    val id = ownTrackId(rawId, files)
                    if (id == null) continue
                    val whole = tracks.open(id, textUs)
                    if (whole != null) {
                        streams[i] = Lines(id, format, delay).also { activeText += it }
                        streamResetFlags[i] = true
                    }
                    // (a kind whose lines don't come here is Media3's to show, and that has none for what is loaded)
                    if (!first && whole != true && mayReloadText()) reload = true
                } else if (useOwnAudio && isAudio(picked)) {
                    val rawId = format.id.orEmpty()
                    if (VeraStandbySlots.isStandbyId(rawId)) continue
                    val id = ownTrackId(rawId, files)
                    if (id.isNullOrEmpty()) continue
                    val covered = audio.open(id, positionUs, expectSeek = !first || positionUs > 0L)
                    if (covered != null) {
                        activeAudioId = id
                        streams[i] = AudioStream(id, audio.formatOf(id) ?: format)
                        streamResetFlags[i] = true
                        if (!first && !covered) reload = true
                    }
                }
            }
            val wasFirst = first
            first = false

            var at = inner.selectTracks(
                Array(selections.size) { i -> selections[i].takeIf { !isOurs(streams[i]) } },
                mayRetainStreamFlags,
                theirs,
                streamResetFlags,
                positionUs,
            )
            if (reload) {
                onReload()
                // (nothing is loaded for a time before the video, so this clears what is)
                inner.seekToUs(NOWHERE)
                at = inner.seekToUs(at)
                for (i in theirs.indices) if (theirs[i] != null) streamResetFlags[i] = true
            }
            for (i in streams.indices) if (!isOurs(streams[i])) streams[i] = theirs[i]
            other = theirs.firstOrNull { it != null }
            if (at != positionUs) {
                jumpText(at)
                audio?.jump(at)
            } else if (wasFirst && positionUs > 0L) {
                // Initial resume seek lands at positionUs; ensure active audio cursor drops pre-seek prepare frames.
                audio?.jump(at)
            }
            maybeResumeLoading(at)
            return at
        }

        private fun maybeResumeLoading(positionUs: Long) {
            if (loadPaused && audio?.activeFull(activeAudioId, positionUs) != true) {
                loadPaused = false
                periodCallback?.onContinueLoadingRequested(this)
            }
        }

        override fun continueLoading(loadingInfo: LoadingInfo): Boolean {
            if (audio?.activeFull(activeAudioId, loadingInfo.playbackPositionUs) == true) {
                loadPaused = true
                return false
            }
            loadPaused = false
            return inner.continueLoading(loadingInfo)
        }

        override fun getBufferedPositionUs(): Long {
            val base = inner.bufferedPositionUs
            val audioId = activeAudioId
            if (audio == null || audioId == null || base == C.TIME_END_OF_SOURCE) return base
            val audioPos = audio.bufferedUs(audioId)
            return if (audioPos == C.TIME_UNSET) base else minOf(base, audioPos)
        }

        /** On a keyframe near there, or exactly there */
        override fun getAdjustedSeekPositionUs(positionUs: Long, seekParameters: SeekParameters): Long =
            VeraSeekMode.landing(positionUs, seekParameters) { inner.getAdjustedSeekPositionUs(positionUs, it) }

        override fun seekToUs(positionUs: Long): Long {
            var at = inner.seekToUs(positionUs)
            // If inner already initiated an extractor seek (`pendingResetPositionUs == at`), avoid a redundant NOWHERE reload;
            // `audio.jump(at)` already cleared `unread` and armed `expectFromUs` so stale samples cannot play.
            if (audio != null && !audio.jump(at) && inner.bufferedPositionUs != at) {
                onReload()
                inner.seekToUs(NOWHERE)
                at = inner.seekToUs(at)
                audio.jump(at)
            }
            jumpText(at)
            maybeResumeLoading(at)
            return at
        }

        /** The video starts over when a server lost it and can't go on from there: a jump the player doesn't ask for */
        override fun readDiscontinuity(): Long = inner.readDiscontinuity().also {
            if (it != C.TIME_UNSET) {
                jumpText(it)
                audio?.jump(it)
                maybeResumeLoading(it)
            }
        }

        override fun discardBuffer(positionUs: Long, toKeyframe: Boolean) {
            inner.discardBuffer(positionUs, toKeyframe)
            // (later subtitles are still to show then)
            tracks.passed(minOf(positionUs, positionUs - delayUs()))
            audio?.passed(positionUs)
            maybeResumeLoading(positionUs)
        }

        /** What the player reads an embedded subtitle from */
        internal inner class Lines(val id: String, private val format: Format, delayUs: Long) : VeraTextLines {
            private var told = false

            override var delayUs = delayUs
                private set

            override fun move(toUs: Long, delayUs: Long) {
                // (one at a time is on)
                tracks.jump(toUs)
                this.delayUs = delayUs
            }

            // (asked before the lines are: the last ones are here by then)
            private fun allLoaded() = inner.bufferedPositionUs == C.TIME_END_OF_SOURCE

            override fun isReady(): Boolean = allLoaded() && tracks.over(id) || tracks.next(id, keep = true) != null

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
                    if (!all || !tracks.over(id)) return C.RESULT_NOTHING_READ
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

        /** What the player reads a file's own audio track from without resetting video or HTTP */
        internal inner class AudioStream(val id: String, private val format: Format) : SampleStream {
            private var told = false

            private fun allLoaded() = inner.bufferedPositionUs == C.TIME_END_OF_SOURCE

            override fun isReady(): Boolean = allLoaded() || audio?.next(id, keep = true) != null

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
                val sample = audio?.next(id, keep = readFlags and SampleStream.FLAG_PEEK != 0)
                if (sample == null) {
                    if (!all) return C.RESULT_NOTHING_READ
                    buffer.setFlags(C.BUFFER_FLAG_END_OF_STREAM)
                    return C.RESULT_BUFFER_READ
                }
                buffer.setFlags(sample.flags)
                buffer.timeUs = sample.timeUs
                if (readFlags and SampleStream.FLAG_OMIT_SAMPLE_DATA == 0) {
                    buffer.ensureSpaceForWrite(sample.data.size)
                    buffer.data!!.put(sample.data)
                }
                return C.RESULT_BUFFER_READ
            }

            override fun skipData(positionUs: Long): Int = 0
        }

        /** What the player reads a subtitle file next to the video from */
        internal class LateStream(
            val id: String,
            private val format: Format,
            private val cues: List<VeraSubtitleFile.EncodedCue>,
            fromUs: Long,
            delayUs: Long,
        ) : VeraTextLines {
            private var told = false
            private var sinceUs = fromUs - LATE_PICTURE_US
            private var index = 0

            override var delayUs = delayUs
                private set

            override val file get() = format.id

            override fun move(toUs: Long, delayUs: Long) {
                sinceUs = toUs - LATE_PICTURE_US
                index = 0
                this.delayUs = delayUs
            }

            override fun isReady(): Boolean = true

            override fun maybeThrowError() = Unit

            override fun readData(formatHolder: FormatHolder, buffer: DecoderInputBuffer, readFlags: Int): Int {
                if (!told || readFlags and SampleStream.FLAG_REQUIRE_FORMAT != 0) {
                    formatHolder.format = format
                    told = true
                    return C.RESULT_FORMAT_READ
                }
                // (what is over by then, also behind one that lasts the whole video)
                while (index < cues.size && cues[index].endUs <= sinceUs) index++
                if (index >= cues.size) {
                    buffer.setFlags(C.BUFFER_FLAG_END_OF_STREAM)
                    return C.RESULT_BUFFER_READ
                }
                val cue = cues[index]
                if (readFlags and SampleStream.FLAG_PEEK == 0) index++
                buffer.setFlags(C.BUFFER_FLAG_KEY_FRAME)
                buffer.timeUs = cue.startUs
                if (readFlags and SampleStream.FLAG_OMIT_SAMPLE_DATA == 0) {
                    buffer.ensureSpaceForWrite(cue.data.size)
                    buffer.data!!.put(cue.data)
                }
                return C.RESULT_BUFFER_READ
            }

            // (it is where it should be: this place is the video's, and later subtitles still have lines from before it)
            override fun skipData(positionUs: Long): Int = 0
        }
    }

    companion object {
        private const val OWN = "0:"

        internal fun ownTrackId(rawId: String, files: Boolean): String? =
            if (!files) rawId else if (rawId.startsWith(OWN)) rawId.removePrefix(OWN) else null
        private const val NOWHERE = -86_400_000_000L // (a day before the video)
        private const val MOST = 24 shl 20
        private const val AUDIO_PHONE_MOST = 32 shl 20
        /** With this much memory for the app, 90 s of a film's largest sound (Atmos, DTS-HD) fits beside its other ones */
        private const val ROOMY_HEAP = 480L shl 20
        private const val AUDIO_ROOMY_MOST = 64 shl 20
        private const val AUDIO_ACTIVE_PHONE_MOST = 24 shl 20
        private const val AUDIO_ACTIVE_TV_MOST = 16 shl 20
        private const val AUDIO_TV_MOST = 12 shl 20
        private const val LATE_PICTURE_US = 250_000L

        /** Whether [item]'s subtitles come from here. HLS and DASH have their tracks in parts of their own: a subtitle file
         *  next to one of those is Media3's, in the item itself. */
        fun hosts(item: MediaItem): Boolean = item.localConfiguration?.let {
            Util.inferContentTypeForUriAndMimeType(it.uri, it.mimeType) == C.CONTENT_TYPE_OTHER
        } == true

        /** Byte cap for inactive tracks in [VeraAudioTracks]: 64 MiB on a phone that gives the app 480 MiB or more, else 32 MiB (bounded by heap/12), 12 MiB on non-low-RAM TV, 0 on low-RAM TV. */
        fun defaultAudioBudget(tv: Boolean = false, lowRam: Boolean = false, maxHeapBytes: Long = Runtime.getRuntime().maxMemory()): Int = when {
            tv && lowRam -> 0
            tv -> minOf(AUDIO_TV_MOST.toLong(), maxHeapBytes / 16).toInt()
            lowRam -> minOf(AUDIO_TV_MOST.toLong(), maxHeapBytes / 16).toInt()
            maxHeapBytes >= ROOMY_HEAP -> AUDIO_ROOMY_MOST
            else -> minOf(AUDIO_PHONE_MOST.toLong(), maxHeapBytes / 12).toInt()
        }

        /** Ahead-only byte cap for the active audio track in [VeraAudioTracks] (enforced via `continueLoading` backpressure): 24 MiB on phone, 16 MiB on non-low-RAM TV, 0 on low-RAM TV. */
        fun defaultActiveAudioBudget(tv: Boolean = false, lowRam: Boolean = false, maxHeapBytes: Long = Runtime.getRuntime().maxMemory()): Int = when {
            tv && lowRam -> 0
            tv -> minOf(AUDIO_ACTIVE_TV_MOST.toLong(), maxHeapBytes / 12).toInt()
            lowRam -> minOf(AUDIO_TV_MOST.toLong(), maxHeapBytes / 16).toInt()
            else -> minOf(AUDIO_ACTIVE_PHONE_MOST.toLong(), maxHeapBytes / 16).toInt()
        }
    }
}

/** Vera: a file's reader that also hands every subtitle line to [tracks]. Pictures come out of [reader] as they are in the file
 *  ([VeraPictures.packed]) and only go there, packed: Media3 is told of their track, but gets none of them. */
@OptIn(UnstableApi::class)
internal class VeraTextTap(
    reader: Extractor, private val tracks: VeraTextTracks, private val parsers: SubtitleParser.Factory?,
) : ForwardingExtractor(reader) {
    override fun init(output: ExtractorOutput) = super.init(object : ForwardingExtractorOutput(output) {
        override fun track(id: Int, type: Int): TrackOutput =
            super.track(id, type).let { if (type == C.TRACK_TYPE_TEXT) Tap(it, tracks, parsers, id) else it }
    })

    override fun seek(position: Long, timeUs: Long) {
        tracks.begin(timeUs)
        super.seek(position, timeUs)
    }

    private class Tap(
        output: TrackOutput, private val tracks: VeraTextTracks, private val parsers: SubtitleParser.Factory?, private val number: Int,
    ) : ForwardingTrackOutput(output) {
        private val decoder = CueDecoder()
        private var id: String? = null
        private var data = ByteArray(0)
        /** For a picture track, and what has come of it; null for a track of words */
        private var pictures: VeraMediaPictures? = null
        private val packed = VeraPacked()

        override fun format(format: Format) {
            if (parsers != null && VeraPictures.takes(format, parsers)) {
                val name = format.id ?: "pictures-$number"
                pictures = VeraMediaPictures(parsers, format).also { tracks.has(name, it) }
                id = name
                return super.format(VeraPictures.unpackedFormat(format, parsers).buildUpon().setId(name).build())
            }
            pictures = null
            id = format.id?.takeIf { format.sampleMimeType == MimeTypes.APPLICATION_MEDIA3_CUES }?.also { tracks.has(it) }
            super.format(format)
        }

        override fun sampleData(input: DataReader, length: Int, allowEndOfInput: Boolean): Int =
            sampleData(input, length, allowEndOfInput, TrackOutput.SAMPLE_DATA_PART_MAIN)

        override fun sampleData(input: DataReader, length: Int, allowEndOfInput: Boolean, sampleDataPart: Int): Int =
            if (pictures != null) packed.add(input, length, allowEndOfInput) else super.sampleData(input, length, allowEndOfInput, sampleDataPart)

        // (Media3 hands over a line it has read in one piece)
        override fun sampleData(data: ParsableByteArray, length: Int) = sampleData(data, length, TrackOutput.SAMPLE_DATA_PART_MAIN)

        override fun sampleData(data: ParsableByteArray, length: Int, sampleDataPart: Int) {
            if (pictures != null) return packed.add(data, length)
            if (id != null) this.data = data.data.copyOfRange(data.position, data.position + length)
            super.sampleData(data, length, sampleDataPart)
        }

        override fun sampleMetadata(timeUs: Long, flags: Int, size: Int, offset: Int, cryptoData: TrackOutput.CryptoData?) {
            val id = id
            val pictures = pictures
            if (pictures != null && id != null) {
                val data = packed.take(size, offset)
                // (these mostly have no end, and only unpacking one would tell)
                return tracks.add(id, timeUs, C.TIME_UNSET, VeraPictures.pack(data), pictures.fresh(data), pictures.lasts(data))
            }
            if (id != null) tracks.add(id, timeUs, end(timeUs), data)
            super.sampleMetadata(timeUs, flags, size, offset, cryptoData)
        }

        private fun end(start: Long): Long {
            val lasts = decoder.decode(start, data, 0, data.size).durationUs
            return if (lasts == C.TIME_UNSET) C.TIME_UNSET else start + lasts
        }
    }
}
