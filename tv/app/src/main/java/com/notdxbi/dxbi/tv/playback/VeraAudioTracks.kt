package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import java.util.TreeMap

/**
 * Vera: the compressed audio samples a progressive video file has loaded, of all its tracks, also those that are off.
 * Switching between the file's own audio tracks (or back from borrowed audio) reads straight from here, so the video
 * buffer and HTTP connection stay untouched (rules and proofs: `vera/proofs/AudioKeptSpec.lean`).
 *
 * Memory is strictly bounded for **both** active and inactive tracks:
 *  - Inactive tracks are trimmed to [INACTIVE_BEHIND] (2 s) behind playback and capped collectively at [inactiveMost]
 *    (evicting the largest inactive track when exceeded, the one left last after all others: `mayGoNow` in the proof).
 *  - The one the viewer left for sound from another copy ([home]) is the one they go back to, and often the largest: it's
 *    never evicted. It is trimmed like an inactive track, and [activeMost] holds for it as if it still played.
 *  - The active track is trimmed to [BEHIND] (12 s) behind playback and throttles `continueLoading` once its **ahead**
 *    (unread) bytes reach [activeMost] with at least [MIN_ACTIVE_AHEAD_US] buffered ahead (`activeFull()`).
 */
internal class VeraAudioTracks(
    private val inactiveMost: Int,
    private val activeMost: Int = inactiveMost,
) {
    class Sample(val timeUs: Long, val flags: Int, val data: ByteArray) {
        internal var load = 0
        internal var unread = false
    }

    private class Track(var format: Format) {
        val samples = TreeMap<Long, ArrayList<Sample>>()
        var bytes = 0
        /** Exact byte count of samples currently in [unread] (ahead of the audio renderer's read position). */
        var unreadBytes = 0
        /** Nothing is missing since the last extractor seek (`begin`) */
        var whole = true
        /** Earliest timestamp guaranteed retained (never wiped to null on seeks past 0). */
        var floorUs: Long? = null
        /** Latest queued timestamp; [C.TIME_UNSET] when empty */
        var lastTimeUs: Long = C.TIME_UNSET
        /** Non-null while waiting for an out-of-buffer seek/resume to arrive from the extractor. */
        var expectFromUs: Long? = null
        /** Latest timestamp handed to the audio renderer since the last renderer reset (`open`/`jump`), or [C.TIME_UNSET]. */
        var deliveredUs: Long = C.TIME_UNSET
        /** [load] generation when [deliveredUs] was handed to the renderer. */
        var deliveredLoad: Int = 0
        /** What the player hasn't read; null when this track is off */
        var unread: ArrayDeque<Sample>? = null

        val prerollUs: Long get() = if (format.sampleMimeType == MimeTypes.AUDIO_OPUS) OPUS_PREROLL_US else 0L

        fun clearUnread(keepActive: Boolean) {
            unread?.forEach { it.unread = false }
            unreadBytes = 0
            unread = if (keepActive) ArrayDeque() else null
        }

        fun resetDelivered() {
            deliveredUs = C.TIME_UNSET
            deliveredLoad = 0
        }
    }

    private val tracks = HashMap<String, Track>()
    /** Closed last, while none of them plays */
    private var home: Track? = null
    /** Closed last, also with another one on */
    private var left: Track? = null
    /** Of those that neither play nor are [home] */
    private var inactiveBytes = 0
    private var lastPassedUs: Long = C.TIME_UNSET
    private var load = 0
    private var disabled = false

    /** Disables buffering and frees all stored samples (e.g. single-audio TV files where no own-track switch is possible). */
    @Synchronized
    fun disable() {
        disabled = true
        home = null
        left = null
        for (track in tracks.values) {
            track.remove(track.samples) { true }
            track.clearUnread(keepActive = false)
            track.resetDelivered()
            track.whole = false
            track.lastTimeUs = C.TIME_UNSET
        }
        inactiveBytes = 0
    }

    /** Registers (or updates) an audio track from the extractor's `TrackOutput.format(...)`. */
    @Synchronized
    fun has(id: String, format: Format) {
        val existing = tracks[id]
        if (existing != null) existing.format = format
        else tracks[id] = Track(format)
    }

    /** Number of progressive audio tracks seen in this file. */
    @Synchronized
    fun trackCount(): Int = tracks.size

    @Synchronized
    fun formats(): List<Format> = tracks.values.map { it.format }

    /**
     * The sound from [fromUs] to [toUs] of a track that has all of it now, [first] before others, then the smallest. It only
     * looks: what plays and what's kept stays as it is.
     */
    @Synchronized
    fun window(first: String?, fromUs: Long, toUs: Long, plays: (Format) -> Boolean): Pair<Format, List<Sample>>? {
        val track = tracks.entries.filter { (_, t) ->
            t.whole && t.expectFromUs == null && t.samples.isNotEmpty() && t.samples.firstKey() <= fromUs && t.lastTimeUs >= toUs && plays(t.format)
        }.minWithOrNull(compareBy({ it.key != first }, { it.value.bytes }))?.value ?: return null
        return track.format to track.samples.subMap(track.samples.floorKey(fromUs)!!, true, toUs, true).values.flatten()
    }

    @Synchronized
    fun formatOf(id: String): Format? = tracks[id]?.format

    /**
     * The extractor seeked to [atUs] (or just before it):
     *  - On an out-of-buffer seek (backward before `firstKey`, forward past `lastTimeUs + MAX_GAP_US`, or after an
     *    uncovered `jump`/`open` where `expectFromUs != null`), drops **all** old samples (both read and unread) so
     *    zero already-played samples remain ahead of `atUs` and zero interior holes can exist (`AudioKeptSpec.lean`).
     *  - On a contiguous in-place reload, drops unread samples after `atUs` and everything older than `atUs - BEHIND`,
     *    preserving already-read samples up to the playhead for reload deduplication.
     */
    @Synchronized
    fun begin(atUs: Long) {
        if (disabled) return
        load++
        val staleBefore = atUs - BEHIND
        for (track in tracks.values) {
            val inactive = track.unread == null
            val contiguous = track.expectFromUs == null &&
                track.samples.isNotEmpty() &&
                track.samples.firstKey() <= atUs &&
                atUs <= track.lastTimeUs + MAX_GAP_US
            if (!contiguous) {
                track.remove(track.samples) { true }
                track.clearUnread(keepActive = !inactive)
            } else {
                track.remove(track.samples.tailMap(atUs, false)) { inactive || it.unread }
                track.remove(track.samples.headMap(staleBefore, false)) { true }
                track.unread?.removeAll { !it.unread }
            }
            track.whole = true
            track.expectFromUs = null
            track.floorUs = if (atUs > 0L) {
                if (track.samples.isEmpty()) atUs else minOf(atUs, track.samples.firstKey())
            } else {
                null
            }
            track.lastTimeUs = if (track.samples.isEmpty()) C.TIME_UNSET else track.samples.lastKey()
        }
    }

    @Synchronized
    fun add(id: String, timeUs: Long, flags: Int, data: ByteArray) {
        if (disabled) return
        val track = tracks[id] ?: return
        if (!track.whole) return
        // While awaiting an out-of-buffer seek, ignore stale in-flight samples from the old position until
        // either `begin()` runs or a sample near `expectFromUs` arrives (e.g. startup at 0:00).
        val wait = track.expectFromUs
        if (wait != null) {
            if (timeUs < wait - MAX_KEYFRAME_BACKUP_US || timeUs > wait + MAX_GAP_US) return
            track.expectFromUs = null
        }
        val same = track.samples.getOrPut(timeUs) { ArrayList(1) }
        same.firstOrNull { it.load != load && it.data.contentEquals(data) }?.let { it.load = load; return }
        val sample = Sample(timeUs, flags, data).also { it.load = load }
        same += sample
        if (track.floorUs != null && timeUs < track.floorUs!!) track.floorUs = timeUs
        if (track.lastTimeUs == C.TIME_UNSET || timeUs > track.lastTimeUs) track.lastTimeUs = timeUs
        val queue = track.unread
        if (queue != null) {
            // Never queue a sample older than what the audio renderer already received since the last
            // renderer reset (prevents out-of-order frames when an extractor re-reads from an earlier keyframe).
            val behindDelivered = track.deliveredUs != C.TIME_UNSET &&
                (timeUs < track.deliveredUs || (timeUs == track.deliveredUs && load != track.deliveredLoad))
            if (!behindDelivered) {
                sample.unread = true
                track.unreadBytes += data.size
                queue.add(queue.indexOfLast { before -> before.timeUs <= timeUs } + 1, sample)
            }
        }
        track.bytes += data.size
        if (track.spare) {
            inactiveBytes += data.size
            evictInactiveIfNeeded()
        }
    }

    /**
     * Turns [id] on at [nowUs]. Returns:
     *  - `true` when the track is whole and `nowUs - prerollUs` has not fallen behind `floorUs`
     *    (`AudioKeptSpec.lean`'s `switchNeedsReload`: a whole track that is momentarily empty right after a seek
     *    or silent near the playhead already has all samples on the way and must not reload the video buffer),
     *  - `false` when the track was evicted (`!whole`) or `target < floorUs` and a seek/reload is needed,
     *  - `null` when [id] is unknown here (falls through to Media3's own period).
     */
    @Synchronized
    fun open(id: String, nowUs: Long, expectSeek: Boolean = true): Boolean? {
        val track = tracks[id] ?: return null
        if (track.spare) inactiveBytes = (inactiveBytes - track.bytes).coerceAtLeast(0)
        // (one of the video's own plays again)
        home?.let { was -> home = null; if (was !== track) inactiveBytes += was.bytes }
        track.resetDelivered()
        val target = nowUs - track.prerollUs
        val needsReload = switchNeedsReload(track, target)
        if (!needsReload) {
            track.expectFromUs = null
            if (track.samples.isNotEmpty()) track.hand(target)
            else track.clearUnread(keepActive = true)
            return true
        } else if (!expectSeek) {
            track.expectFromUs = null
            track.clearUnread(keepActive = true)
            return true
        } else {
            track.clearUnread(keepActive = true)
            track.expectFromUs = target
            return false
        }
    }

    @Synchronized
    fun close(id: String) {
        val track = tracks[id] ?: return
        if (track.unread != null) {
            track.clearUnread(keepActive = false)
            track.resetDelivered()
            track.expectFromUs = null
            left = track
            // (with another of the video's own on already, this one isn't what they go back to)
            if (home == null && tracks.values.none { it.unread != null }) home = track
            else inactiveBytes += track.bytes
            evictInactiveIfNeeded()
        }
    }

    /**
     * Repositions active track(s) after a seek or discontinuity to [nowUs].
     * Returns `false` if any active track does not cover `nowUs - prerollUs` — in that case `unread` is
     * cleared and `expectFromUs` is armed so stale samples from the old position never play while seeking.
     */
    @Synchronized
    fun jump(nowUs: Long): Boolean {
        var ok = true
        for (track in tracks.values) {
            if (track.unread == null) continue
            track.resetDelivered()
            val target = nowUs - track.prerollUs
            if (covers(track, target)) {
                track.expectFromUs = null
                track.hand(target)
            } else {
                ok = false
                track.clearUnread(keepActive = true)
                track.expectFromUs = target
            }
        }
        return ok
    }

    /** The next sample for the player; [keep] leaves it queued for peek reads. */
    @Synchronized
    fun next(id: String, keep: Boolean = false): Sample? {
        val track = tracks[id] ?: return null
        val q = track.unread ?: return null
        return if (keep) {
            q.firstOrNull()
        } else {
            q.removeFirstOrNull()?.also { sample ->
                if (sample.unread) {
                    sample.unread = false
                    track.unreadBytes = (track.unreadBytes - sample.data.size).coerceAtLeast(0)
                }
                if (track.deliveredUs == C.TIME_UNSET || sample.timeUs >= track.deliveredUs) {
                    track.deliveredUs = sample.timeUs
                    track.deliveredLoad = sample.load
                }
            }
        }
    }

    /** Latest buffered sample timestamp for [id], or [C.TIME_UNSET] when empty. */
    @Synchronized
    fun bufferedUs(id: String): Long = tracks[id]?.lastTimeUs ?: C.TIME_UNSET

    /**
     * True when the active track's **ahead** (unread) bytes have reached [activeMost] AND it already holds at least
     * [MIN_ACTIVE_AHEAD_US] ahead of playback (`AudioKeptSpec.lean`'s `allowContinueLoading`).
     * Excludes the behind-playhead back-buffer so lossless audio does not prematurely cut the video buffer.
     * [activeId] null: none of the video's own plays, and it goes by [home].
     */
    @Synchronized
    fun activeFull(activeId: String?, playbackPosUs: Long): Boolean {
        if (activeMost <= 0) return false
        val track = (if (activeId == null) home else tracks[activeId]) ?: return false
        val ahead = if (track === home) track.bytes else track.unreadBytes
        if (ahead < activeMost || track.lastTimeUs == C.TIME_UNSET) return false
        val refPos = if (playbackPosUs != C.TIME_UNSET) playbackPosUs else lastPassedUs
        if (refPos == C.TIME_UNSET) return false
        return track.lastTimeUs - refPos >= MIN_ACTIVE_AHEAD_US
    }

    /** Playback reached [nowUs]: keep [BEHIND] (12 s) for the active track and [INACTIVE_BEHIND] (2 s) for inactive tracks. */
    @Synchronized
    fun passed(nowUs: Long) {
        lastPassedUs = nowUs
        trimInactiveBehind(nowUs)
        val activeBefore = nowUs - BEHIND
        for (track in tracks.values) {
            if (track.unread == null) continue
            val dropped = track.remove(track.samples.headMap(activeBefore, false)) { true }
            if (dropped) {
                track.unread?.removeAll { !it.unread }
                track.floorUs = maxOf(track.floorUs ?: Long.MIN_VALUE, activeBefore)
                track.lastTimeUs = if (track.samples.isEmpty()) C.TIME_UNSET else track.samples.lastKey()
            }
        }
    }

    private val Track.spare: Boolean get() = unread == null && this !== home

    private fun evictInactiveIfNeeded() {
        if (inactiveBytes > inactiveMost && lastPassedUs != C.TIME_UNSET) {
            trimInactiveBehind(lastPassedUs)
        }
        while (inactiveBytes > inactiveMost) {
            val biggest = tracks.values.filter { it.spare && it.bytes > 0 && (it !== left || it.bytes > inactiveMost) }.maxByOrNull { it.bytes } ?: break
            biggest.whole = false
            biggest.remove(biggest.samples) { true }
            biggest.lastTimeUs = C.TIME_UNSET
        }
    }

    private fun trimInactiveBehind(nowUs: Long) {
        val before = nowUs - INACTIVE_BEHIND
        for (track in tracks.values) {
            if (track.unread != null) continue
            val dropped = track.remove(track.samples.headMap(before, false)) { true }
            if (dropped) {
                track.floorUs = maxOf(track.floorUs ?: Long.MIN_VALUE, before)
                track.lastTimeUs = if (track.samples.isEmpty()) C.TIME_UNSET else track.samples.lastKey()
            }
        }
    }

    private fun switchNeedsReload(track: Track, target: Long): Boolean {
        if (!track.whole) return true
        val floor = track.floorUs
        return floor != null && target < floor
    }

    private fun covers(track: Track, target: Long): Boolean {
        if (!track.whole) return false
        val floor = track.floorUs
        if (floor != null && target < floor) return false
        if (track.samples.isEmpty() || track.lastTimeUs == C.TIME_UNSET) return false
        val lo = track.samples.firstKey()
        return lo <= target + MAX_GAP_US && target <= track.lastTimeUs + MAX_GAP_US
    }

    /**
     * Hands every sample from the latest keyframe in `[target - MAX_KEYFRAME_BACKUP_US, target]`
     * onward (`AudioKeptSpec.lean`'s `hand`), so TrueHD major sync frames and Opus 80 ms preroll
     * are always delivered without grabbing stale samples from a distant earlier position.
     */
    private fun Track.hand(target: Long) {
        clearUnread(keepActive = true)
        var start = target
        val minKey = target - MAX_KEYFRAME_BACKUP_US
        val head = samples.subMap(minKey, true, target, true).descendingMap()
        outer@ for ((ts, list) in head) {
            for (s in list) {
                if (s.flags and C.BUFFER_FLAG_KEY_FRAME != 0) {
                    start = ts
                    break@outer
                }
            }
        }
        val queue = unread!!
        for (list in samples.tailMap(start, true).values) {
            for (s in list) {
                s.unread = true
                unreadBytes += s.data.size
                queue += s
            }
        }
    }

    private fun Track.remove(from: MutableMap<Long, ArrayList<Sample>>, which: (Sample) -> Boolean): Boolean {
        var removedAny = false
        val counted = spare
        val times = from.values.iterator()
        while (times.hasNext()) {
            val at = times.next()
            at.removeAll { sample ->
                which(sample).also {
                    if (it) {
                        removedAny = true
                        bytes -= sample.data.size
                        if (sample.unread) {
                            sample.unread = false
                            unreadBytes = (unreadBytes - sample.data.size).coerceAtLeast(0)
                        }
                        if (counted) inactiveBytes = (inactiveBytes - sample.data.size).coerceAtLeast(0)
                    }
                }
            }
            if (at.isEmpty()) times.remove()
        }
        return removedAny
    }

    companion object {
        /** More than `VeraPlayback`'s 10 s back-buffer so `-10 s` stays in-buffer without reload. */
        const val BEHIND = 12_000_000L
        /** Inactive tracks only need 2 s behind playback (for keyframe/Opus backup on switch), saving RAM on TV & phone. */
        const val INACTIVE_BEHIND = 2_000_000L
        /** Opus standard seek preroll (RFC 7845 / Matroska SeekPreRoll). */
        const val OPUS_PREROLL_US = 80_000L
        /** Maximum lookback for an audio keyframe (TrueHD major sync is ~106 ms; 2 s covers every codec). */
        const val MAX_KEYFRAME_BACKUP_US = 2_000_000L
        /** Maximum tolerance between buffered audio timestamps and a seek/open target before requiring a seek. */
        const val MAX_GAP_US = 1_000_000L
        /** Minimum ahead audio buffered before `activeFull()` pauses `continueLoading`. */
        const val MIN_ACTIVE_AHEAD_US = 10_000_000L
    }
}
