package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.C
import java.util.TreeMap

/**
 * Vera: the subtitle lines a video file has loaded, of all its tracks, also those that are off. The one turned on takes its
 * lines from here (rules and proofs: vera/proofs/SubtitleKeptSpec.lean).
 *
 * Written while the video loads, read by the player. Over [most] bytes, the biggest track that is off is no longer kept.
 */
internal class VeraTextTracks(private val most: Int) {
    /** [end] is [C.TIME_UNSET] for one that stays until the next (a picture) */
    class Line(val start: Long, val end: Long, val data: ByteArray) {
        /** Which load it came with last */
        internal var load = 0
        internal var unread = false
    }

    private class Track {
        val lines = TreeMap<Long, ArrayList<Line>>()
        var bytes = 0
        /** Nothing is missing since the last load began */
        var whole = true
        /** What the player hasn't read; null for a track that is off */
        var unread: ArrayDeque<Line>? = null
    }

    private val tracks = HashMap<String, Track>()
    private var bytes = 0
    private var load = 0

    /** The file has a track [id] whose lines come here */
    @Synchronized
    fun has(id: String) {
        tracks.getOrPut(id) { Track() }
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

    @Synchronized
    fun add(id: String, start: Long, end: Long, data: ByteArray) {
        val track = tracks[id] ?: return
        if (!track.whole) return
        val same = track.lines.getOrPut(start) { ArrayList(1) }
        same.firstOrNull { it.load != load && it.data.contentEquals(data) }?.let { it.load = load; return }
        val line = Line(start, end, data).also { it.load = load }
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
        tracks[id]?.unread = null
    }

    /** A jump to [now] */
    @Synchronized
    fun jump(now: Long) = tracks.values.forEach { if (it.unread != null) it.hand(now) }

    /** The next line for the player; [keep] leaves it for the time after */
    @Synchronized
    fun next(id: String, keep: Boolean = false): Line? = tracks[id]?.unread?.let {
        if (keep) it.firstOrNull() else it.removeFirstOrNull()?.also { line -> line.unread = false }
    }

    /** The video is at [now] or later */
    @Synchronized
    fun passed(now: Long) {
        val before = now - BEHIND
        for (track in tracks.values) track.remove(track.lines.headMap(before, false)) { it.end == C.TIME_UNSET || it.end < before }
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
    }
}
