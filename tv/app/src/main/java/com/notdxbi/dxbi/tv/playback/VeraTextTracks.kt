package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.C
import java.util.TreeMap
import java.util.concurrent.Executor

/**
 * Vera: the subtitle lines a video file has loaded, of all its tracks, also those that are off. The one turned on takes its
 * lines from here (rules and proofs: vera/proofs/SubtitleKeptSpec.lean).
 *
 * Written while the video loads, read by the player. Over [most] bytes, the biggest track that is off is no longer kept.
 *
 * Pictures (PGS, VobSub, DVB) are kept packed ([VeraPictures.pack]). Only those of the track that is on are unpacked, by
 * [worker], a few ahead of the player ([VeraPictures]).
 */
internal class VeraTextTracks(private val most: Int, private val worker: Executor = VeraPictures.worker) {
    /** [end] is [C.TIME_UNSET] for one that stays until the next (a picture) */
    class Line(val start: Long, val end: Long, val data: ByteArray) {
        /** Which load it came with last */
        internal var load = 0
        internal var unread = false
        /** Unpacks without the ones before it */
        internal var fresh = true
    }

    private class Track(val pictures: VeraPictures?) {
        val lines = TreeMap<Long, ArrayList<Line>>()
        var bytes = 0
        /** Nothing is missing since the last load began */
        var whole = true
        /** What the player hasn't read; null for a track that is off */
        var unread: ArrayDeque<Line>? = null

        // (the rest is for pictures)
        /** Unpacked, for the player to read */
        val ready = ArrayDeque<Line>()
        /** Goes up when the player reads from another place on: what is being unpacked then is no longer wanted */
        var turn = 0
        /** [worker] is on it */
        var busy = false
        /** The player hasn't asked for one since the last turn */
        var first = false
        /** What was unpacked last */
        var last: Line? = null
    }

    private val tracks = HashMap<String, Track>()
    private var bytes = 0
    private var load = 0

    /** The file has a track [id] whose lines come here; [pictures] unpacks them when they come packed */
    @Synchronized
    fun has(id: String, pictures: VeraPictures? = null) {
        tracks.getOrPut(id) { Track(pictures) }
    }

    /** The file is read from another place on, [at] or a little before */
    @Synchronized
    fun begin(at: Long) {
        load++
        for (track in tracks.values) {
            // (these come again. One the player has read stays, so it isn't read twice)
            track.remove(track.lines.tailMap(at, false)) { track.unread == null || it.unread }
            track.unread?.removeAll { it.start > at }
            track.whole = true
        }
    }

    /** [fresh]: it unpacks without the ones before it */
    @Synchronized
    fun add(id: String, start: Long, end: Long, data: ByteArray, fresh: Boolean = true) {
        val track = tracks[id] ?: return
        if (!track.whole) return
        val same = track.lines.getOrPut(start) { ArrayList(1) }
        same.firstOrNull { it.load != load && it.data.contentEquals(data) }?.let { it.load = load; return }
        val line = Line(start, end, data).also { it.load = load; it.fresh = fresh }
        same += line
        track.unread?.let {
            line.unread = true
            // (by when they start: they come before older ones when the video starts over by itself)
            it.add(it.indexOfLast { before -> before.start <= start } + 1, line)
        }
        track.bytes += data.size
        bytes += data.size
        while (bytes > most) {
            val biggest = tracks.values.filter { it.unread == null && it.bytes > 0 }.maxByOrNull { it.bytes } ?: break
            biggest.whole = false
            biggest.remove(biggest.lines) { true }
        }
    }

    /** Turns [id] on at [now]. False when some of its lines are missing (the video has to load again), null when they don't
     *  come here at all. */
    @Synchronized
    fun open(id: String, now: Long): Boolean? {
        val track = tracks[id] ?: return null
        track.hand(now)
        return track.whole
    }

    @Synchronized
    fun close(id: String) {
        val track = tracks[id] ?: return
        track.unread = null
        track.turned()
    }

    /** A jump to [now] */
    @Synchronized
    fun jump(now: Long) = tracks.values.forEach { if (it.unread != null) it.hand(now) }

    /** The next line for the player; [keep] leaves it for the time after */
    @Synchronized
    fun next(id: String, keep: Boolean = false): Line? {
        val track = tracks[id] ?: return null
        if (track.pictures == null) return if (keep) track.unread?.firstOrNull() else track.take()
        unpack(track)
        if (track.first) {
            track.first = false
            // (a paused player only asks once a second, and the picture that shows now should be there the first time)
            val until = System.nanoTime() + FIRST_NS
            while (track.busy && track.ready.isEmpty()) {
                val left = (until - System.nanoTime()) / 1_000_000
                if (left <= 0) break
                lock.wait(left)
            }
        }
        return if (keep) track.ready.firstOrNull() else track.ready.removeFirstOrNull()?.also { unpack(track) }
    }

    /** All that has loaded of [id] is read, and no picture is on its way either */
    @Synchronized
    fun over(id: String): Boolean = tracks[id]?.let { it.unread.isNullOrEmpty() && it.ready.isEmpty() && !it.busy } != false

    @Suppress("PLATFORM_CLASS_MAPPED_TO_KOTLIN")
    private val lock get() = this as Object

    private fun Track.take(): Line? = unread?.removeFirstOrNull()?.also { it.unread = false }

    private fun Track.turned() {
        turn++
        ready.clear()
        first = true
    }

    private fun Track.wants() = !unread.isNullOrEmpty() && ready.size < AHEAD

    private fun unpack(track: Track) {
        val pictures = track.pictures ?: return
        if (track.busy || !track.wants()) return
        track.busy = true
        worker.execute { while (unpackOne(track, pictures)) Unit }
    }

    /** On [worker]. False when there is nothing more to do for now. */
    private fun unpackOne(track: Track, pictures: VeraPictures): Boolean {
        val line: Line
        val turn: Int
        val before: List<Line>?
        synchronized(this) {
            val next = if (track.wants()) track.take() else null
            if (next == null) {
                track.busy = false
                lock.notifyAll()
                return false
            }
            line = next
            turn = track.turn
            before = track.before(line)
            track.last = line
        }
        if (before != null) {
            pictures.reset()
            before.forEach { pictures.unpack(it.data, it.start, show = false) }
        }
        val out = pictures.unpack(line.data, line.start, show = true)
        synchronized(this) {
            if (track.turn == turn) {
                track.ready += out
                lock.notifyAll()
            }
        }
        return true
    }

    /** What has to be unpacked again before [line], from the last fresh one on; null when it simply follows the one before.
     *  Only what came with the same load: between two loads there can be a gap. */
    private fun Track.before(line: Line): List<Line>? {
        val same = lines.headMap(line.start, true).values.flatten().filter { it.load == line.load }.takeWhile { it !== line }
        if (same.isNotEmpty() && same.last() === last) return null
        return if (line.fresh) emptyList() else same.drop(same.indexOfLast { it.fresh }.coerceAtLeast(0))
    }

    /** The video is at [now] or later */
    @Synchronized
    fun passed(now: Long) {
        val before = now - BEHIND
        for (track in tracks.values) {
            // (the picture that shows then stays, with the ones it can't be unpacked without)
            val from = track.lines.headMap(before, true).descendingMap().values
                .firstNotNullOfOrNull { at -> at.lastOrNull { it.end == C.TIME_UNSET && it.fresh && it.load == load } }?.start ?: before
            track.remove(track.lines.headMap(before, false)) { if (it.end == C.TIME_UNSET) it.start < from else it.end < before }
        }
    }

    private fun Track.hand(at: Long) {
        // (the picture on screen can be a little older, and a sign may be a line for each picture)
        val now = at - PICTURE
        // (a picture stays until the next one)
        val picture = lines.headMap(now, true).descendingMap().values.firstNotNullOfOrNull { at -> at.lastOrNull { it.end == C.TIME_UNSET } }
        unread = lines.values.flatten().filterTo(ArrayDeque()) {
            it.unread = if (it.end == C.TIME_UNSET) it.start > now || it === picture else it.end > now
            it.unread
        }
        turned()
    }

    private fun Track.remove(from: MutableMap<Long, ArrayList<Line>>, which: (Line) -> Boolean) {
        val times = from.values.iterator()
        while (times.hasNext()) {
            val at = times.next()
            at.removeAll { line ->
                which(line).also { if (it) { bytes -= line.data.size; this@VeraTextTracks.bytes -= line.data.size } }
            }
            if (at.isEmpty()) times.remove()
        }
    }

    private companion object {
        /** More than the player keeps of the picture behind it, for "back 10 seconds" */
        const val BEHIND = 60_000_000L
        const val PICTURE = 250_000L
        /** How many pictures wait unpacked */
        const val AHEAD = 4
        /** The longest the player waits for the first one */
        const val FIRST_NS = 100_000_000L
    }
}
