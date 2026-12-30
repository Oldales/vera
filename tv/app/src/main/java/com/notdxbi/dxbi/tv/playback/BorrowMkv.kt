package com.notdxbi.dxbi.tv.playback

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.extractor.mkv.MatroskaExtractor
import androidx.media3.extractor.text.SubtitleParser
import com.notdxbi.dxbi.tv.DevicePlatform
import java.io.ByteArrayOutputStream
import java.util.zip.DataFormatException
import java.util.zip.Inflater

/**
 * An MKV's index only says where its keyframes are. From each, the blocks follow each other, and only the head of one says
 * how long it is: a reader ([Walk]) has to step from head to head to find the sound between the pictures. A hundred places
 * are walked side by side, with one request for a step of all of them. The clusters between two keyframes are such places too:
 * the head of each says where the next one begins ([Walk.split]). Where sound is needed at once, the file is read whole, out of
 * one answer that stays open ([Front]).
 */
@OptIn(UnstableApi::class)
class BorrowMkv private constructor(
    private val bytes: BorrowBytes, durationMs: Long, sounds: List<Format>,
    private val tracks: List<Track>, private val starts: LongArray, private val timesUs: LongArray, private val scale: Long,
    all: Boolean, private val allTracks: List<TrackMeta> = emptyList(),
    private val fileSize: Long = bytes.size,
    override val subtitles: BorrowTextIndex? = null,
    texts: List<Format> = emptyList(),
    private val subTracks: List<Track> = emptyList(),
) : BorrowFile(durationMs, sounds, all, texts) {

    /** [lasts]: how long one of several sounds in a block is, in nanoseconds. [before]: bytes every one of them begins with.
     *  [zlib]: track payload is zlib-compressed (common for MKV text subtitles). */
    internal class Track(val number: Long, val lasts: Long, val before: ByteArray?, val zlib: Boolean = false)

    /** Minimal header facts for every track, used to estimate steady-state request cost without reading clusters. */
    internal class TrackMeta(
        val number: Long,
        val type: Long,
        val codecId: String,
        val defaultDurationNs: Long,
        val flagLacing: Long,
    )

    override fun textTrackNumber(text: Int): Long = subTracks.getOrNull(text)?.number ?: -1L

    override fun reader(sound: Int, subtitle: Int, onSubtitle: ((BorrowSubSample) -> Unit)?): BorrowReader =
        Reader(bytes, tracks[sound], sub = if (onSubtitle != null) subTracks.getOrNull(subtitle) else null, onSub = onSubtitle)

    override fun reader(
        sound: Int,
        bytes: BorrowBytes,
        lotBytes: Long?,
        subtitle: Int,
        onSubtitle: ((BorrowSubSample) -> Unit)?,
        lineBps: () -> Long,
        mobileData: () -> Boolean,
    ): BorrowReader = Reader(bytes, tracks[sound], lotBytes, if (onSubtitle != null) subTracks.getOrNull(subtitle) else null, onSubtitle, lineBps, mobileData)

    override fun sequentialReader(
        sound: Int,
        bytes: BorrowBytes,
        lotBytes: Long?,
        subtitle: Int,
        onSubtitle: ((BorrowSubSample) -> Unit)?,
    ): BorrowReader = BorrowSeqReader(bytes, tracks[sound], starts, timesUs, scale, fileSize, lotBytes, if (onSubtitle != null) subTracks.getOrNull(subtitle) else null, onSubtitle)

    override fun cost(sound: Int, lotBytes: Long?): BorrowCost? {
        val target = tracks.getOrNull(sound) ?: return null
        val format = sounds.getOrNull(sound) ?: return null
        val durationSec = (durationMs / 1000.0).coerceAtLeast(0.001)
        val cueCount = starts.size.coerceAtLeast(1)
        val gopSec = durationSec / cueCount
        val targetBitrateBps = when {
            format.bitrate > 0 -> format.bitrate.toLong()
            format.averageBitrate > 0 -> format.averageBitrate.toLong()
            else -> fallbackBitrateBps(format.sampleMimeType)
        }
        val targetMeta = allTracks.firstOrNull { it.number == target.number }
        val targetFramesPerSec = framesPerSec(targetMeta?.type ?: 2L, targetMeta?.codecId.orEmpty(), targetMeta?.defaultDurationNs ?: 0L)
        val targetAvgBytes = (targetBitrateBps / 8.0) / targetFramesPerSec.coerceAtLeast(1.0)
        var stepBlocksPerSec = if (targetAvgBytes <= SHORT) 0.0 else targetFramesPerSec
        var hasTrueHdNeighbor = false
        var anyNeighborLaced = false
        for (meta in allTracks) {
            if (meta.number == target.number) continue
            when (meta.type) {
                1L -> stepBlocksPerSec += framesPerSec(1L, meta.codecId, meta.defaultDurationNs)
                2L -> {
                    if (meta.codecId == "A_TRUEHD") {
                        hasTrueHdNeighbor = true
                        stepBlocksPerSec += TRUEHD_STEP_PENALTY
                    } else {
                        val fps = framesPerSec(2L, meta.codecId, meta.defaultDurationNs)
                        if (meta.flagLacing != 0L) {
                            anyNeighborLaced = true
                            stepBlocksPerSec += fps / LACING_FACTOR
                        } else {
                            stepBlocksPerSec += fps
                        }
                    }
                }
            }
        }
        // Fitted against B1's real cluster-hopping reader (16 MKVs, mkvmerge laced vs ffmpeg unlaced):
        // want() + hop() share SIDE_BY_SIDE=100, giving ~50-60 effective lanes on long laced files and ~42 unlaced.
        val baseLanes = when {
            anyNeighborLaced && gopSec <= 4.0 -> 60.0
            anyNeighborLaced -> 50.0
            else -> 42.0
        }
        var lanes = if (durationSec < 60.0) minOf(baseLanes, cueCount.toDouble()) else baseLanes
        // (a TV loads less in one go, so fewer places of the index are read side by side: BorrowTvLotsTest)
        if (lotBytes != null) lanes = minOf(lanes, LANES_PER_PLACE * lotBytes * 8 / targetBitrateBps.coerceAtLeast(1) / gopSec)
        val estReqPerSec = stepBlocksPerSec / lanes.coerceAtLeast(1.0)
        return BorrowCost(
            isMp4 = false,
            estimatedReqPerSec = estReqPerSec,
            avgCueGapSec = gopSec,
            totalTracks = allTracks.size,
            audioTracks = allTracks.count { it.type == 2L },
            hasTrueHdNeighbor = hasTrueHdNeighbor,
            bitrateBps = targetBitrateBps,
        )
    }

    /**
     * From one place the index names to the next, or a part of that way: [from] a cluster to where the next one begins.
     * [until]: the next place in the index. [out]: what it found, in order.
     */
    internal class Walk(
        val index: Int,
        from: Long,
        private var end: Long,
        private val track: Track,
        private val scale: Long,
        private val until: Long = end,
        private val sub: Track? = null,
    ) {
        var at = from
            private set
        private var cluster = 0L
        private var need = 0
        /** Where the next cluster begins, as the length of this one says; -1 when it doesn't, or there's none on the way */
        private var hop = -1L
        private var groupEnd = -1L
        private var pendingSubTimeUs = C.TIME_UNSET
        private var pendingSubDurUs = C.TIME_UNSET
        private var pendingSubData: ByteArray? = null
        val out = ArrayDeque<BorrowSample>()
        val subOut = ArrayDeque<BorrowSubSample>()
        val done get() = at >= end
        /** The blocks didn't end where the next cluster was to begin: it goes on by itself, and the walk from there is wrong */
        var strayed = false
            private set
        /** Why it can't go on. It only counts once its turn comes. */
        var broken: Exception? = null

        fun want(look: Int) = BorrowPiece(at, minOf(end - at, maxOf(need, look).toLong()).toInt())

        /** The head of the next cluster, unless this walk is about to get there itself */
        fun hop(look: Int): BorrowPiece? =
            if (hop < want(look).end || hop >= end) null else BorrowPiece(hop, minOf(end - hop, look.toLong()).toInt())

        private fun flushSub() {
            val data = pendingSubData
            if (data != null) subOut += BorrowSubSample(pendingSubTimeUs, pendingSubDurUs, data)
            pendingSubData = null
            pendingSubTimeUs = C.TIME_UNSET
            pendingSubDurUs = C.TIME_UNSET
        }

        /** [b]: what is at [place], a [hop]. When a cluster begins there, the way from there on is a walk of its own. */
        fun split(place: Long, b: ByteArray): Walk? {
            if (place != hop || at > place || place >= end) return null
            hop = -1
            if (b.size < 4 || uint(b, 0, 4) != CLUSTER) return null
            val next = Walk(index, place, end, track, scale, until, sub)
            end = place
            if (at >= end || (groupEnd >= 0 && at >= groupEnd)) {
                flushSub()
                groupEnd = -1L
            }
            return next
        }

        /** A step of [length] from here doesn't end by [end] */
        private fun strays(length: Long): Boolean {
            if (strayed || end == until || at + length <= end) return false
            end = until
            hop = -1
            strayed = true
            return true
        }

        /** [data]: the file from [at] on, possibly extending into the next walk */
        fun feed(data: ByteArray, look: Int) {
            val available = minOf(end - at, data.size.toLong()).toInt()
            val b = if (available == data.size) data else data.copyOf(available)
            var p = 0
            need = 0
            // (what's asked for has to be there when it comes)
            fun lacks(length: Long): Boolean {
                if (p + length <= b.size) return false
                if (at + length > end || length > MOST_BLOCK) throw BorrowRefused("a block is broken")
                need = length.toInt()
                return true
            }
            while (at < end && p < b.size) {
                if (groupEnd >= 0 && at >= groupEnd) {
                    flushSub()
                    groupEnd = -1L
                }
                val id = id(b, p)
                val size = if (id == null) null else size(b, p + id.second)
                if (id == null || size == null) {
                    // (what's left of the file is no block)
                    if (at + (b.size - p) >= end) { if (!strays(end - at + 1)) at = end }
                    else if (b.size - p >= MOST_HEAD) throw BorrowRefused("a block is broken")
                    break
                }
                val head = id.second + size.second
                if (id.first == CLUSTER) {
                    flushSub()
                    groupEnd = -1L
                    strays(head.toLong())
                    at += head
                    p += head
                    hop = if (size.first == UNKNOWN || strayed) -1 else (at + size.first).let { if (it < end) it else -1 }
                    continue
                }
                if (id.first == GROUP) {
                    flushSub()
                    strays(head.toLong())
                    groupEnd = if (size.first == UNKNOWN) -1L else at + head + size.first
                    at += head
                    p += head
                    continue
                }
                if (size.first == UNKNOWN) throw BorrowRefused("a part without a length")
                val whole = head + size.first
                strays(whole)
                when (id.first) {
                    TIME -> {
                        if (lacks(whole)) return
                        cluster = uint(b, p + head, size.first.toInt())
                    }
                    BLOCK_DURATION -> {
                        if (sub != null && groupEnd >= 0 && size.first in 1..8 && at + whole <= end) {
                            if (p + whole > b.size) { need = whole.toInt(); return }
                            pendingSubDurUs = uint(b, p + head, size.first.toInt()) * scale / 1000
                        }
                    }
                    SIMPLE, BLOCK -> {
                        if (lacks(head + minOf(size.first, 4L + 8))) return
                        val number = size(b, p + head) ?: throw BorrowRefused("a block is broken")
                        if (number.first == track.number) {
                            // (the head of what follows comes along)
                            if (lacks(whole)) { need = minOf(whole + look, end - at).toInt(); return }
                            block(b, p + head + number.second, p + whole.toInt())
                        } else if (sub != null && number.first == sub.number) {
                            // A broken or oversized subtitle block must never break borrowed audio.
                            if (whole <= MOST_BLOCK && at + whole <= end) {
                                if (p + whole > b.size) { need = minOf(whole + look, end - at).toInt(); return }
                                subBlock(b, p + head + number.second, p + whole.toInt(), inGroup = id.first == BLOCK && groupEnd >= 0)
                            }
                        }
                    }
                }
                at += whole
                if (p + whole > b.size) break
                p += whole.toInt()
            }
            if (at >= end || (groupEnd >= 0 && at >= groupEnd)) {
                flushSub()
                if (groupEnd >= 0 && at >= groupEnd) groupEnd = -1L
            }
        }

        private fun subBlock(b: ByteArray, from: Int, to: Int, inGroup: Boolean) {
            val s = sub ?: return
            if (from + 3 > to) return // malformed subtitle block: skip without aborting borrowed audio
            val time = cluster + ((b[from].toInt() shl 8) or (b[from + 1].toInt() and 0xff)).toShort()
            val timeUs = time * scale / 1000
            val payload = b.copyOfRange(from + 3, to)
            val data = when {
                s.zlib -> inflate(payload) ?: return
                s.before != null -> s.before + payload
                else -> payload
            }
            if (inGroup) {
                pendingSubTimeUs = timeUs
                pendingSubData = data
            } else {
                subOut += BorrowSubSample(timeUs, if (s.lasts > 0) s.lasts / 1000 else C.TIME_UNSET, data)
            }
        }

        private fun block(b: ByteArray, from: Int, to: Int) {
            if (from + 3 > to) throw BorrowRefused("a block is broken")
            val time = cluster + ((b[from].toInt() shl 8) or (b[from + 1].toInt() and 0xff)).toShort()
            val first = time * scale / 1000
            var p = from + 3
            val lacing = b[from + 2].toInt() shr 1 and 3
            if (lacing == 0) return add(b, first, p, to)
            val count = (b[p++].toInt() and 0xff) + 1
            val lengths = IntArray(count)
            when (lacing) {
                1 -> for (i in 0 until count - 1) do { val x = b[p++].toInt() and 0xff; lengths[i] += x } while (x == 255)
                2 -> lengths.fill((to - p) / count)
                3 -> for (i in 0 until count - 1) {
                    val x = size(b, p) ?: throw BorrowRefused("a block is broken")
                    p += x.second
                    // (the first is a length, the others how much longer than the one before)
                    lengths[i] = if (i == 0) x.first.toInt() else lengths[i - 1] + (x.first - ((1L shl (7 * x.second - 1)) - 1)).toInt()
                }
            }
            if (lacing != 2) lengths[count - 1] = to - p - lengths.take(count - 1).sum()
            for ((i, length) in lengths.withIndex()) {
                if (length < 0 || p + length > to) throw BorrowRefused("a block is broken")
                add(b, first + i * track.lasts / 1000, p, p + length)
                p += length
            }
        }

        private fun add(b: ByteArray, timeUs: Long, from: Int, to: Int) {
            out += BorrowSample(timeUs, if (track.before == null) b.copyOfRange(from, to) else track.before + b.copyOfRange(from, to))
        }
    }

    /** The file whole from where the first walk is, for as long as sound is needed at once.
     *  [bounded]: when true (initial MKV burst), EOF at the range end returns false instead of throwing. */
    private class Front(private val stream: BorrowStream, private val bounded: Boolean = false) {
        private var held = ByteArray(0)
        private var ended = false
        private val from get() = stream.at - held.size
        val streamAt get() = stream.at

        /** Extend the buffer without keeping bytes that the next walk has already passed.
         *  Returns false only when a [bounded] range stream reached its end cleanly. */
        fun more(at: Long): Boolean {
            val have = from(at)
            if (ended) {
                if (bounded) return false
                throw BorrowRefused("it ends too soon")
            }
            val skip = (at - stream.at).coerceAtLeast(0)
            val b = stream.read()
            if (b.isEmpty()) {
                ended = true
                // A previous chunk can already hold the final bytes of the file when the next cue widens.
                if (have.isEmpty()) {
                    if (bounded) return false
                    throw BorrowRefused("it ends too soon")
                }
                held = have
                return true
            }
            held = when {
                skip == 0L -> have + b
                skip < b.size -> b.copyOfRange(skip.toInt(), b.size)
                else -> ByteArray(0)
            }
            return true
        }

        /** What there is from [at] on */
        fun from(at: Long): ByteArray {
            val offset = at - from
            return when {
                offset == 0L -> held
                offset in 1 until held.size.toLong() -> held.copyOfRange(offset.toInt(), held.size)
                else -> ByteArray(0)
            }
        }

        fun close() = stream.close()
    }

    private inner class Reader(
        private val source: BorrowBytes,
        private val track: Track,
        private val lotBytes: Long? = null,
        private val sub: Track? = null,
        private val onSub: ((BorrowSubSample) -> Unit)? = null,
        private val lineBps: () -> Long = { 0L },
        private val mobileData: () -> Boolean = { false },
    ) : BorrowReader {
        /** In the file's order, one after the other: also several between two places the index names */
        private val walks = ArrayDeque<Walk>()
        private var next = 0
        private var front: Front? = null
        private var streamStartedMs = -1L
        private var thinCapped = false
        /** Bounded first-read burst (`BorrowAudioSpec.lean` §4): replaces ~100 intra-cluster hops on startup. */
        private var burstActive = false
        private var burstDone = false
        private var burstStartedMs = -1L
        private var burstEndByte = -1L
        /** Cumulative burst bytes consumed on mobile data across seeks on this reader (never reset on seek). */
        private var mobileBurstUsedBytes = 0L
        private val donorBps = BorrowRules.totalBitrateBps(fileSize, durationMs)
        /** What came so far: how long one sound is, and how much a second takes */
        private var count = 0L
        private var size = 0L
        private var spanUs = 0L
        private var lastUs = -1L
        /** Where the video was when it began to read here */
        private var soughtUs = 0L

        override val ended get() = walks.isEmpty() && next >= starts.size

        override fun seek(timeUs: Long) {
            // (sound for a picture can come a moment before it in the file)
            var to = timesUs.binarySearch(timeUs - BEFORE_US).let { if (it >= 0) it else -it - 2 }.coerceAtLeast(0)
            while (to > 0 && starts[to] == starts[to - 1]) to--
            rest()
            thinCapped = false
            burstDone = false
            // Walks beyond a proposed hop are speculative until their predecessor reaches that boundary.
            walks.clear()
            next = to
            lastUs = -1
            soughtUs = timeUs
        }

        override fun rest() {
            front?.close()
            front = null
            streamStartedMs = -1L
            burstActive = false
            burstStartedMs = -1L
            burstEndByte = -1L
        }

        private fun walk(i: Int) = Walk(i, starts[i], if (i + 1 < starts.size) starts[i + 1] else fileSize, track, scale, sub = sub)

        /** The heads of one step: wider [INITIAL_LOOK] (8 KiB) while priming swallows small interleaved audio blocks. */
        private fun look(aheadMs: Long): Int {
            val each = if (count == 0L) 0 else (size / count).toInt()
            val normal = if (each in 1..SHORT) each + HEAD else HEAD
            return if (aheadMs < BorrowRules.READY_MS) maxOf(normal, INITIAL_LOOK) else normal
        }

        private fun lotMs(): Long {
            val known = spanUs >= 2_000_000
            val second = if (known) (size * 1_000_000 / spanUs).coerceAtLeast(1) else if (lotBytes == null) 80_000 else UNKNOWN_SECOND
            return if (lotBytes == null) (LOT_BYTES * 1000 / second).coerceIn(60_000, 600_000) else (lotBytes * 1000 / second).coerceIn(20_000, 600_000)
        }

        override fun read(aheadMs: Long): List<BorrowSample>? = read(aheadMs, Long.MAX_VALUE)

        override fun read(aheadMs: Long, filmBufMs: Long): List<BorrowSample>? {
            walks.firstOrNull()?.broken?.let { throw it }
            if (filmBufMs >= BorrowRules.FILM_LOW_MS) thinCapped = false
            val nowMs = System.nanoTime() / 1_000_000
            // Bounded first MKV burst (`BorrowAudioSpec.lean` §4): one time- and size-capped range read over `Front`.
            val line = lineBps()
            if (burstActive) {
                val elapsed = (nowMs - burstStartedMs).coerceAtLeast(0L)
                val firstAt = walks.firstOrNull()?.at ?: Long.MAX_VALUE
                if (firstAt >= burstEndByte || !BorrowRules.mayBurst(aheadMs, filmBufMs, elapsed, line, donorBps, false)) {
                    rest()
                    burstDone = true
                }
            }
            if (!burstDone && (burstActive || walks.isNotEmpty()) &&
                BorrowRules.mayBurst(aheadMs, filmBufMs, if (burstActive) (nowMs - burstStartedMs).coerceAtLeast(0L) else 0L, line, donorBps, false)
            ) {
                if (!burstActive) startBurst(nowMs, line)
                if (burstActive) {
                    whole(aheadMs)
                    return collectSamples()
                }
            }
            val streamMs = when {
                thinCapped -> BorrowRules.MAX_STREAM_MS
                front != null && streamStartedMs >= 0 -> (nowMs - streamStartedMs).coerceAtLeast(0)
                else -> 0L
            }
            if (front != null && filmBufMs < BorrowRules.FILM_LOW_MS && streamMs >= BorrowRules.MAX_STREAM_MS) {
                thinCapped = true
                rest()
            }
            when (BorrowRules.next(aheadMs, lotMs() / 2, source.left, walks.size, next < starts.size, front != null, filmBufMs, streamMs)) {
                BorrowRules.Read.REST -> { rest(); return null }
                BorrowRules.Read.WIDEN -> {
                    val until = timesUs[next] + lotMs() * 1000
                    while (next < starts.size && walks.size < BorrowRules.SIDE_BY_SIDE && (walks.isEmpty() || timesUs[next] < until)) {
                        walks += walk(next++)
                    }
                }
                BorrowRules.Read.WHOLE -> whole(aheadMs)
                BorrowRules.Read.ROUND -> { rest(); round(BorrowRules.window(aheadMs), aheadMs) }
            }
            return collectSamples()
        }

        private fun startBurst(nowMs: Long, line: Long) {
            val first = walks.firstOrNull() ?: return
            val targetUs = maxOf(soughtUs, timesUs[first.index]) + BorrowRules.READY_MARGIN_MS * 1000L
            var endIdx = first.index + 1
            while (endIdx < starts.size && timesUs[endIdx] < targetUs) endIdx++
            val cueSpan = ((if (endIdx < starts.size) starts[endIdx] else fileSize) - first.at).coerceAtLeast(0L)
            val cap = if (mobileData()) {
                (BorrowRules.BURST_MOBILE_MAX_BYTES - mobileBurstUsedBytes).coerceAtLeast(0L)
            } else {
                BorrowRules.BURST_MAX_BYTES
            }
            val wantBytes = BorrowRules.burstBytes(cueSpan, line, cap)
            if (wantBytes <= 0L) {
                burstDone = true
                return
            }
            rest()
            burstEndByte = first.at + wantBytes
            front = Front(source.stream(first.at, burstEndByte), bounded = true)
            burstActive = true
            burstStartedMs = nowMs
        }

        private fun collectSamples(): List<BorrowSample> {
            val out = ArrayList<BorrowSample>()
            while (walks.isNotEmpty()) {
                val first = walks.first()
                out += first.out
                first.out.clear()
                if (onSub != null) while (first.subOut.isNotEmpty()) onSub.invoke(first.subOut.removeFirst())
                if (!first.done) break
                walks.removeFirst()
            }
            for (s in out) {
                count++
                size += s.data.size
                if (lastUs in 0..s.timeUs) spanUs += s.timeUs - lastUs
                lastUs = s.timeUs
            }
            if (ended) rest()
            return out
        }

        /** The stream goes on, and whichever walks it comes by */
        private fun whole(aheadMs: Long) {
            val at = walks.first().at
            val front = front ?: Front(source.stream(at)).also {
                front = it
                streamStartedMs = System.nanoTime() / 1_000_000
            }
            val before = front.streamAt
            val ok = front.more(at)
            if (burstActive && mobileData()) {
                mobileBurstUsedBytes += (front.streamAt - before).coerceAtLeast(0L)
            }
            if (!ok) {
                rest()
                burstDone = true
                return
            }
            val look = look(aheadMs)
            var i = 0
            while (i < walks.size) {
                val walk = walks[i]
                if (walk.broken != null) return
                if (!walk.done) {
                    val here = front.from(walk.at)
                    if (here.isEmpty()) return
                    step(walk, here, look)
                    if (!walk.done) return
                }
                i++
            }
        }

        /** One request for a step of each, and for the clusters that follow. Only places less than [windowMs] past the last sound. */
        private fun round(windowMs: Long, aheadMs: Long) {
            val until = maxOf(timesUs[walks.first().index], soughtUs, lastUs) + windowMs * 1000
            val look = look(aheadMs)
            var bytesLeft = if (lotBytes == null) ROUND else minOf(ROUND, lotBytes / 4)
            val pieces = ArrayList<BorrowPiece>()
            val whose = ArrayList<Walk>()
            fun ask(walk: Walk, piece: BorrowPiece) { pieces += piece; whose += walk; bytesLeft -= piece.length }
            for (walk in walks) {
                if (walk.done || walk.broken != null) continue
                if (pieces.isNotEmpty() && timesUs[walk.index] >= until) break
                if (pieces.size == BorrowRules.SIDE_BY_SIDE || bytesLeft <= 0) break
                ask(walk, walk.want(look))
                if (pieces.size < BorrowRules.SIDE_BY_SIDE) walk.hop(look)?.let { ask(walk, it) }
            }
            // (two of one walk: where it is, and its next cluster)
            val hops = pieces.indices.map { it > 0 && whose[it] === whose[it - 1] }
            source.read(pieces).forEachIndexed { i, b ->
                val walk = whose[i]
                val place = walks.indexOf(walk)
                if (place < 0 || walk.broken != null) return@forEachIndexed // (one before it strayed)
                if (!hops[i]) step(walk, b, look)
                else walk.split(pieces[i].at, b)?.let { walks.add(place + 1, it); step(it, b, look) }
            }
        }

        private fun step(walk: Walk, b: ByteArray, look: Int) {
            val before = walk.strayed
            try {
                walk.feed(b, look)
            } catch (e: BorrowRefused) {
                walk.broken = e
            } catch (e: RuntimeException) { // (a file nobody has tried before)
                walk.broken = e
            }
            if (walk.strayed && !before) {
                val after = walks.indexOf(walk) + 1
                while (after < walks.size && walks[after].index == walk.index) walks.removeAt(after)
            }
        }
    }

    companion object {
        private const val CLUSTER = 0x1F43B675L
        private const val GROUP = 0xA0L
        private const val BLOCK = 0xA1L
        private const val SIMPLE = 0xA3L
        private const val BLOCK_DURATION = 0x9BL
        private const val TIME = 0xE7L
        private const val FLAG_HEARING_IMPAIRED = 0x55ABL
        private const val MAX_INFLATE = 256 shl 10
        private const val SEGMENT = 0x18538067L
        private const val SEEK_HEAD = 0x114D9B74L
        private const val INFO = 0x1549A966L
        private const val TRACKS = 0x1654AE6BL
        private const val CUES = 0x1C53BB6BL
        private const val ATTACHMENTS = 0x1941A469L
        private const val UNKNOWN = -1L

        /** The longest head of a block, and what's in it before the sound */
        private const val HEAD = 48
        /** Wider initial hop look (8 KiB) while priming swallows small interleaved audio blocks on giant clusters. */
        private const val INITIAL_LOOK = 8 shl 10
        /** First chunk read when combining Cues + multipart probe into a single round-trip. */
        private const val CUES_FIRST = 256 shl 10
        /** Above 1 MiB, read Cues via single-piece [whole] instead of concatenating probed + tail in RAM. */
        private const val COMBINED_PROBE_MAX_BYTES = 1L shl 20
        /** An id and a length */
        private const val MOST_HEAD = 12
        private const val SHORT = 4096
        /** Measured across mkvmerge-muxed AC-3/multi-track MKVs (~6.5 frames/block when FlagLacing != 0). */
        private const val LACING_FACTOR = 6.5
        /** Conservative penalty so clean copies rank ahead of TrueHD neighbors when available. */
        private const val TRUEHD_STEP_PENALTY = 40.0
        /** The most one round asks for */
        private const val ROUND = 4L shl 20
        private const val MOST_BLOCK = 1 shl 20
        private const val LOT_BYTES = 24L shl 20
        /** On a TV, what a second of sound may take before that's known: as much as DTS and a bit */
        private const val UNKNOWN_SECOND = 250_000L
        private const val LANES_PER_PLACE = 0.8
        private const val BEFORE_US = 700_000L

        /** An id with its length mark, and how many bytes it takes; null when it isn't all there */
        private fun id(b: ByteArray, at: Int): Pair<Long, Int>? {
            if (at >= b.size) return null
            val n = Integer.numberOfLeadingZeros((b[at].toInt() and 0xff) shl 24) + 1
            if (n > 4) throw BorrowRefused("a block is broken")
            return if (at + n > b.size) null else uint(b, at, n) to n
        }

        /** A length without its mark ([UNKNOWN] for one that isn't said) */
        private fun size(b: ByteArray, at: Int): Pair<Long, Int>? {
            if (at >= b.size) return null
            val n = Integer.numberOfLeadingZeros((b[at].toInt() and 0xff) shl 24) + 1
            if (n > 8) throw BorrowRefused("a block is broken")
            if (at + n > b.size) return null
            val v = uint(b, at, n) and (1L shl 7 * n) - 1
            return (if (v == (1L shl 7 * n) - 1) UNKNOWN else v) to n
        }

        private fun uint(b: ByteArray, at: Int, length: Int): Long {
            if (length > 8 || at + length > b.size) throw BorrowRefused("a number is broken")
            var v = 0L
            for (i in at until at + length) v = v shl 8 or (b[i].toLong() and 0xff)
            return v
        }

        private class Part(val id: Long, val from: Int, val to: Int)

        private fun parts(b: ByteArray, from: Int, to: Int): List<Part> {
            val out = ArrayList<Part>()
            var at = from
            while (at < to) {
                val id = id(b, at) ?: break
                val size = size(b, at + id.second) ?: break
                val start = at + id.second + size.second
                val end = if (size.first == UNKNOWN) to.toLong() else start + size.first
                if (end > to) throw BorrowRefused("a part is broken")
                out += Part(id.first, start, end.toInt())
                at = end.toInt()
            }
            return out
        }

        internal fun open(bytes: BorrowBytes, start: ByteArray, maxPartBytes: Long): BorrowMkv {
            val look = BorrowLook(bytes, start)
            fun at(place: Long, length: Int): ByteArray = look.at(place, length)

            val top = id(start, 0)?.let { id -> size(start, id.second)?.let { id.second + it.second + it.first } }?.takeIf { it in 1..4096 }?.toInt()
                ?: throw BorrowRefused("no header")
            val segment = id(start, top)?.takeIf { it.first == SEGMENT } ?: throw BorrowRefused("no segment")
            val body = top + segment.second + (size(start, top + segment.second) ?: throw BorrowRefused("no segment")).second.toLong()

            var info: ByteArray? = null
            var tracks: ByteArray? = null
            var cues: ByteArray? = null
            var cuesAt = -1L
            var attachmentsAt = -1L
            var place = body
            var first = -1L
            fun whole(place: Long, head: Int, size: Long): ByteArray {
                if (size > maxPartBytes) throw BorrowRefused("its index is too large")
                return at(place + head, size.toInt())
            }
            while (first < 0) {
                look.step("no picture")
                val h = at(place, 12)
                val id = id(h, 0) ?: throw BorrowRefused("a part is broken")
                val size = size(h, id.second) ?: throw BorrowRefused("a part is broken")
                val head = id.second + size.second
                if (id.first == CLUSTER) { first = place; break }
                if (size.first == UNKNOWN) throw BorrowRefused("a part without a length")
                when (id.first) {
                    INFO -> info = whole(place, head, size.first)
                    TRACKS -> tracks = whole(place, head, size.first)
                    CUES -> cues = whole(place, head, size.first)
                    ATTACHMENTS -> attachmentsAt = place
                    SEEK_HEAD -> whole(place, head, size.first).let { b ->
                        for (seek in parts(b, 0, b.size)) if (seek.id == 0x4DBBL) {
                            val say = parts(b, seek.from, seek.to)
                            val what = say.firstOrNull { it.id == 0x53ABL } ?: continue
                            val where = say.firstOrNull { it.id == 0x53ACL } ?: continue
                            val at = body + uint(b, where.from, where.to - where.from)
                            when (uint(b, what.from, what.to - what.from)) {
                                CUES -> cuesAt = at
                                ATTACHMENTS -> attachmentsAt = at
                            }
                        }
                    }
                }
                place += head + size.first
            }
            if (info == null || tracks == null) throw BorrowRefused("no tracks")
            if (cues == null) {
                if (cuesAt < 0) throw BorrowRefused("no index")
                // Combine Cues fetch with a 2-piece multipart probe in one RTT when Cues sits past the head.
                // Retry single-range on any non-blocked BorrowRefused (e.g. 200/416/BorrowSinglePiece) so header
                // parsing still runs before openCandidate decides whether the copy has the language.
                var probed: ByteArray? = null
                if (cuesAt >= 32L && cuesAt + 12L <= bytes.size) {
                    probed = try {
                        val firstLen = minOf(CUES_FIRST.toLong(), bytes.size - cuesAt).toInt()
                        bytes.read(listOf(BorrowPiece(0, 16), BorrowPiece(cuesAt, firstLen)))[1]
                    } catch (e: BorrowRefused) {
                        if (e is BorrowBlocked) throw e
                        null
                    }
                }
                if (probed != null) {
                    val id = id(probed, 0)?.takeIf { it.first == CUES } ?: throw BorrowRefused("no index")
                    val size = size(probed, id.second)?.takeIf { it.first != UNKNOWN } ?: throw BorrowRefused("no index")
                    if (size.first > maxPartBytes) throw BorrowRefused("its index is too large")
                    val headLen = id.second + size.second
                    val end = headLen + size.first.toInt()
                    if (cuesAt + end > bytes.size) throw BorrowRefused("it ends too soon")
                    cues = when {
                        end <= probed.size -> probed.copyOfRange(headLen, end)
                        // Avoid duplicating large Cues (> 1 MiB) via ByteArray concatenation (BorrowAudioSpec §9).
                        size.first > COMBINED_PROBE_MAX_BYTES -> whole(cuesAt, headLen, size.first)
                        else -> probed.copyOfRange(headLen, probed.size) + bytes.read(cuesAt + probed.size, end - probed.size)
                    }
                } else {
                    val h = at(cuesAt, 12)
                    val id = id(h, 0)?.takeIf { it.first == CUES } ?: throw BorrowRefused("no index")
                    val size = size(h, id.second)?.takeIf { it.first != UNKNOWN } ?: throw BorrowRefused("no index")
                    cues = whole(cuesAt, id.second + size.second, size.first)
                }
            }
            return synchronized(INDEX) { read(bytes, start, top, body, first, info, tracks, cues, attachmentsAt) }
        }

        private fun read(
            bytes: BorrowBytes, start: ByteArray, top: Int, body: Long, first: Long,
            info: ByteArray, tracks: ByteArray, cues: ByteArray, attachmentsAt: Long,
        ): BorrowMkv {
            val facts = parts(info, 0, info.size)
            val scale = facts.firstOrNull { it.id == 0x2AD7B1L }?.let { uint(info, it.from, it.to - it.from) } ?: 1_000_000L
            val lasts = facts.firstOrNull { it.id == 0x4489L }?.let { float(info, it) } ?: throw BorrowRefused("it doesn't say how long it is")

            val times = java.util.TreeMap<Long, Long>()
            times[first] = 0L
            for (cue in parts(cues, 0, cues.size)) {
                if (cue.id != 0xBBL) continue
                val say = parts(cues, cue.from, cue.to)
                val time = say.firstOrNull { it.id == 0xB3L }?.let { uint(cues, it.from, it.to - it.from) * scale / 1000 } ?: continue
                for (where in say) if (where.id == 0xB7L) {
                    val at = parts(cues, where.from, where.to).firstOrNull { it.id == 0xF1L }?.let { body + uint(cues, it.from, it.to - it.from) } ?: continue
                    if (at in first until bytes.size) times.merge(at, time, ::minOf)
                }
            }
            if (times.size < 2) throw BorrowRefused("no index")
            // (an index can name times out of order: a place can't begin before the one in front of it)
            var least = 0L
            val timesUs = LongArray(times.size)
            for ((i, t) in times.values.withIndex()) { least = maxOf(least, t); timesUs[i] = least }

            // (the kinds and languages by the player's own reader: a file with only its header)
            val header = start.copyOf(top) + byteArrayOf(0x18, 0x53, 0x80.toByte(), 0x67, 0x01, -1, -1, -1, -1, -1, -1, -1) +
                part(byteArrayOf(0x15, 0x49, 0xA9.toByte(), 0x66), info) + part(byteArrayOf(0x16, 0x54, 0xAE.toByte(), 0x6B), tracks)
            val (audioFormats, textFormats) = allFormats(
                MatroskaExtractor(SubtitleParser.Factory.UNSUPPORTED, MatroskaExtractor.FLAG_EMIT_RAW_SUBTITLE_DATA),
                header,
            )
            val known = ArrayList<Track>()
            val sounds = ArrayList<Format>()
            val subTracks = ArrayList<Track>()
            val texts = ArrayList<Format>()
            val allTracks = ArrayList<TrackMeta>()
            var spoken = 0
            for (entry in parts(tracks, 0, tracks.size)) {
                if (entry.id != 0xAEL) continue
                val say = parts(tracks, entry.from, entry.to)
                fun number(id: Long) = say.firstOrNull { it.id == id }?.let { uint(tracks, it.from, it.to - it.from) }
                val type = number(0x83) ?: 0L
                val number = number(0xD7) ?: continue
                val codecId = say.firstOrNull { it.id == 0x86L }?.let { String(tracks, it.from, it.to - it.from, Charsets.ISO_8859_1) }.orEmpty()
                val defaultDurationNs = number(0x23E383) ?: 0L
                // Matroska spec: FlagLacing (0x9C) defaults to 1 when omitted.
                val flagLacing = number(0x9C) ?: 1L
                allTracks += TrackMeta(number, type, codecId, defaultDurationNs, flagLacing)
                val coding = say.firstOrNull { it.id == 0x6D80L }
                if (type == 2L) {
                    spoken++
                    val format = audioFormats.firstOrNull { it.first.toLong() == number }?.second
                        ?: dts(tracks, say, number, codecId) ?: continue
                    if (format.drmInitData != null) continue
                    val before = if (coding == null) null else before(tracks, coding) ?: continue
                    known += Track(number, defaultDurationNs.takeIf { it > 0L } ?: lasts(format), before)
                    // (what the file says of the track itself: the player's own reader leaves it out)
                    val roles = (if (number(0x55AF) == 1L) C.ROLE_FLAG_COMMENTARY else 0) or (if (number(0x55AC) == 1L) C.ROLE_FLAG_DESCRIBES_VIDEO else 0)
                    sounds += if (roles == 0) format else format.buildUpon().setRoleFlags(format.roleFlags or roles).build()
                } else if (type == 17L) {
                    val raw = textFormats.firstOrNull { it.first.toLong() == number }?.second ?: continue
                    if (raw.drmInitData != null || !BorrowSpokenText.supports(raw.sampleMimeType)) continue
                    val (before, zlib) = if (coding == null) null to false else textCoding(tracks, coding) ?: continue
                    val format = if (number(FLAG_HEARING_IMPAIRED) == 1L) {
                        raw.buildUpon().setRoleFlags(raw.roleFlags or C.ROLE_FLAG_DESCRIBES_MUSIC_AND_SOUND).build()
                    } else raw
                    subTracks += Track(number, defaultDurationNs, before, zlib)
                    texts += format
                }
            }
            if (sounds.isEmpty()) throw BorrowRefused("no sound in its header")
            val durationMs = (lasts * scale / 1_000_000).toLong()
            val subtitles = DevicePlatform.indexBorrowSubtitles(body, first, bytes.size, scale, tracks, cues, durationMs, attachmentsAt)
            return BorrowMkv(
                bytes, durationMs, sounds, known, times.keys.toLongArray(), timesUs, scale,
                all = sounds.size == spoken, allTracks = allTracks, fileSize = bytes.size,
                subtitles = subtitles, texts = texts, subTracks = subTracks,
            )
        }

        /**
         * A DTS track: Media3's reader waits for its first sound to tell whether it's DTS-HD, and there's none here. FFmpeg, which plays
         * every borrowed one, takes both for DTS and finds out by itself. (Of a track marked as lossless the reader says so at once.)
         */
        private fun dts(b: ByteArray, say: List<Part>, number: Long, codecId: String): Format? {
            if (codecId != "A_DTS") return null
            fun words(id: Long) = say.firstOrNull { it.id == id }?.let { String(b, it.from, it.to - it.from, Charsets.UTF_8).trimEnd('\u0000') }
            val audio = say.firstOrNull { it.id == 0xE1L }?.let { parts(b, it.from, it.to) }.orEmpty()
            return Format.Builder().setId(number.toString()).setSampleMimeType(MimeTypes.AUDIO_DTS)
                // (a file that doesn't say its language means English)
                .setLanguage(words(0x22B59D) ?: words(0x22B59C) ?: "eng").setLabel(words(0x536E))
                .setChannelCount(audio.firstOrNull { it.id == 0x9FL }?.let { uint(b, it.from, it.to - it.from).toInt() } ?: 1)
                .setSampleRate(audio.firstOrNull { it.id == 0xB5L }?.let { float(b, it).toInt() } ?: 8000)
                .build()
        }

        private fun framesPerSec(type: Long, codecId: String, defaultDurationNs: Long): Double {
            if (defaultDurationNs > 0L) return 1_000_000_000.0 / defaultDurationNs.toDouble()
            if (type == 1L) return 24.0
            return when {
                codecId.startsWith("A_TRUEHD") -> 1200.0
                codecId.startsWith("A_AC3") || codecId.startsWith("A_EAC3") -> 31.25
                codecId.startsWith("A_AAC") || codecId.startsWith("A_OPUS") -> 46.875
                codecId.startsWith("A_DTS") -> 93.75
                codecId.startsWith("A_MPEG") -> 41.67
                else -> 40.0
            }
        }

        private fun fallbackBitrateBps(mime: String?): Long = when (mime) {
            MimeTypes.AUDIO_AC3 -> 384_000L
            MimeTypes.AUDIO_E_AC3, MimeTypes.AUDIO_E_AC3_JOC -> 640_000L
            MimeTypes.AUDIO_AAC, MimeTypes.AUDIO_MPEG -> 192_000L
            MimeTypes.AUDIO_OPUS -> 160_000L
            MimeTypes.AUDIO_DTS, MimeTypes.AUDIO_DTS_HD -> 1_509_000L
            MimeTypes.AUDIO_FLAC -> 900_000L
            else -> 384_000L
        }

        private fun part(id: ByteArray, data: ByteArray): ByteArray =
            id + java.nio.ByteBuffer.allocate(8).putLong(data.size.toLong() or (1L shl 56)).array() + data

        private fun float(b: ByteArray, p: Part): Double =
            if (p.to - p.from == 4) java.lang.Float.intBitsToFloat(uint(b, p.from, 4).toInt()).toDouble() else java.lang.Double.longBitsToDouble(uint(b, p.from, 8))

        /** Bytes taken off the start of each sound to save room; null for any other way of packing them */
        private fun before(b: ByteArray, coding: Part): ByteArray? {
            val one = parts(b, coding.from, coding.to).singleOrNull { it.id == 0x6240L } ?: return null
            val pack = parts(b, one.from, one.to).firstOrNull { it.id == 0x5034L } ?: return null
            val say = parts(b, pack.from, pack.to)
            val way = say.firstOrNull { it.id == 0x4254L }?.let { uint(b, it.from, it.to - it.from) } ?: 0L
            if (way != 3L) return null
            return say.firstOrNull { it.id == 0x4255L }?.let { b.copyOfRange(it.from, it.to) } ?: ByteArray(0)
        }

        /** Subtitle track ContentEncodings: frame-level header stripping (3) or zlib (0); null for unsupported/encrypted tracks. */
        private fun textCoding(b: ByteArray, coding: Part): Pair<ByteArray?, Boolean>? {
            val one = parts(b, coding.from, coding.to).singleOrNull { it.id == 0x6240L } ?: return null
            val children = parts(b, one.from, one.to)
            if (children.any { it.id == 0x5035L }) return null // encrypted
            // ContentEncodingScope (0x5032): default 1 = frame contents; bit 0 = frames, bit 1 = CodecPrivate only.
            val scope = children.firstOrNull { it.id == 0x5032L }?.let { uint(b, it.from, it.to - it.from) } ?: 1L
            if ((scope and 1L) == 0L) return null to false
            val pack = children.firstOrNull { it.id == 0x5034L } ?: return null
            val say = parts(b, pack.from, pack.to)
            val way = say.firstOrNull { it.id == 0x4254L }?.let { uint(b, it.from, it.to - it.from) } ?: 0L
            return when (way) {
                0L -> null to true
                3L -> (say.firstOrNull { it.id == 0x4255L }?.let { b.copyOfRange(it.from, it.to) } ?: ByteArray(0)) to false
                else -> null
            }
        }

        private fun inflate(compressed: ByteArray): ByteArray? {
            val inflater = Inflater()
            return try {
                inflater.setInput(compressed)
                val out = ByteArrayOutputStream(compressed.size * 2)
                val buf = ByteArray(1024)
                while (!inflater.finished()) {
                    val n = inflater.inflate(buf)
                    if (n == 0) {
                        if (inflater.needsInput() || inflater.needsDictionary()) break
                    } else {
                        if (out.size() + n > MAX_INFLATE) return null
                        out.write(buf, 0, n)
                    }
                }
                out.toByteArray()
            } catch (_: DataFormatException) {
                null
            } finally {
                inflater.end()
            }
        }

        /** Of a track that doesn't say it: a kind with one length */
        private fun lasts(format: Format): Long {
            val samples = when (format.sampleMimeType) {
                MimeTypes.AUDIO_AC3, MimeTypes.AUDIO_E_AC3, MimeTypes.AUDIO_E_AC3_JOC -> 1536L
                MimeTypes.AUDIO_AAC -> 1024L
                MimeTypes.AUDIO_MPEG -> 1152L
                MimeTypes.AUDIO_DTS, MimeTypes.AUDIO_DTS_HD -> 512L
                else -> 0L
            }
            return if (format.sampleRate > 0) samples * 1_000_000_000 / format.sampleRate else 0L
        }
    }
}
