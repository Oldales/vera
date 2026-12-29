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
 * [worker], a few ahead of the player ([VeraPictures]). Unpacked they stay too, up to [mostShown] bytes, for a jump back.
 *
 * [playing]: the video goes on, so the player asks for lines all the time.
 */
internal class VeraTextTracks(
    private val most: Int,
    private val worker: Executor = VeraPictures.worker,
    private val mostShown: Int = most / 4,
    private val playing: () -> Boolean = { false },
) {
    /** [end] is [C.TIME_UNSET] for one that stays until the next (a picture) */
    class Line(val start: Long, val end: Long, val data: ByteArray) {
        /** Which load it came with last */
        internal var load = 0
        internal var unread = false
        /** Unpacks without the ones before it, once the unpacker knows [setup] */
        internal var fresh = true
        /** What was said before it that lasts (DVB), under what it is about */
        internal var setup: Map<Int, ByteArray> = emptyMap()
        /** What it takes while it's kept */
        internal var size = data.size
        /** A picture, unpacked */
        internal var shown: List<Line>? = null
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
        /** What it is on, unless that is no longer wanted */
        var coming: Line? = null
        /** The player hasn't had all that had started at the last turn */
        var first = false
        /** Until when it waits for those, all together ([System.nanoTime]); null until it first has to */
        var until: Long? = null
        /** What was unpacked last */
        var last: Line? = null
        /** What the file has said so far that lasts, in the order it was said */
        var lasting: Map<Int, ByteArray> = emptyMap()
        /** What the lines take that stay unpacked */
        var shownBytes = 0
    }

    private val tracks = HashMap<String, Track>()
    private var bytes = 0
    private var load = 0
    /** The video is here, or a little later */
    private var video = 0L
    /** Where the player reads from since the last turn */
    private var from = 0L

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
            track.lasting = emptyMap()
        }
    }

    /** [fresh]: it unpacks without the ones before it, but for what they said that lasts ([lasts] is what this one says) */
    @Synchronized
    fun add(id: String, start: Long, end: Long, data: ByteArray, fresh: Boolean = true, lasts: Map<Int, ByteArray> = emptyMap()) {
        val track = tracks[id] ?: return
        if (!track.whole) return
        val same = track.lines.getOrPut(start) { ArrayList(1) }
        same.firstOrNull { it.load != load && it.data.contentEquals(data) }?.let {
            it.load = load
            // (of two loads the one that began first has heard more, and on the rest they agree)
            val setup = if (it.setup.size > track.lasting.size) it.setup else track.lasting
            if (!it.fresh || setup.size > it.setup.size) track.forget(it)
            it.setup = setup
            track.lasting = setup
            track.hears(lasts)
            return
        }
        val line = Line(start, end, data).also { it.load = load; it.fresh = fresh; it.setup = track.lasting }
        line.size += track.hears(lasts)
        same += line
        track.unread?.let {
            line.unread = true
            // (by when they start: they come before older ones when the video starts over by itself)
            it.add(it.indexOfLast { before -> before.start <= start } + 1, line)
        }
        track.bytes += line.size
        bytes += line.size
        while (bytes > most) {
            val biggest = tracks.values.filter { it.unread == null && it.bytes > 0 }.maxByOrNull { it.bytes } ?: break
            biggest.whole = false
            biggest.lasting = emptyMap()
            biggest.remove(biggest.lines) { true }
        }
    }

    @Synchronized
    fun keeps(id: String): Boolean = tracks[id]?.whole == true

    /** Turns [id] on at [now]. False when some of its lines are missing (the video has to load again), null when they don't
     *  come here at all. */
    @Synchronized
    fun open(id: String, now: Long): Boolean? {
        val track = tracks[id] ?: return null
        video = now
        from = now
        track.hand(now)
        return track.whole
    }

    @Synchronized
    fun close(id: String) {
        val track = tracks[id] ?: return
        track.unread = null
        track.turned()
        for (at in track.lines.values) at.forEach { track.forget(it) }
    }

    /** A jump to [now] */
    @Synchronized
    fun jump(now: Long) {
        video = now
        from = now
        tracks.values.forEach { if (it.unread != null) it.hand(now) }
    }

    /** The next line for the player; [keep] leaves it for the time after */
    @Synchronized
    fun next(id: String, keep: Boolean = false): Line? {
        val track = tracks[id] ?: return null
        if (track.pictures == null) return if (keep) track.unread?.firstOrNull() else track.take()
        unpack(track)
        if (track.first && !playing()) {
            // (a paused player only draws once a second, and what shows now should be there the first time: the picture, and the
            // empty one that has just taken it away. One that plays asks again in a moment, and its sound and picture would wait.
            // There can be many, and this is the player's own thread: one deadline for all of them)
            while (track.busy && track.ready.isEmpty() && track.due()) {
                val until = track.until ?: (System.nanoTime() + FIRST_NS).also { track.until = it }
                val left = (until - System.nanoTime()) / 1_000_000
                if (left <= 0) {
                    track.first = false
                    break
                }
                lock.wait(left)
            }
        }
        val line = if (keep) track.ready.firstOrNull() else track.ready.removeFirstOrNull()?.also { unpack(track) }
        if (line != null && line.start > from) track.first = false
        return line
    }

    /** All that has loaded of [id] is read, and no picture is on its way either */
    @Synchronized
    fun over(id: String): Boolean = tracks[id]?.let { it.unread.isNullOrEmpty() && it.ready.isEmpty() && !it.busy } != false

    @Suppress("PLATFORM_CLASS_MAPPED_TO_KOTLIN")
    private val lock get() = this as Object

    private fun Track.take(): Line? = unread?.removeFirstOrNull()?.also { it.unread = false }

    /** The next one had started at the last turn (or there may be none left: that is known in a moment) */
    private fun Track.due(): Boolean = (coming ?: unread?.firstOrNull())?.let { it.start <= from } != false

    private fun Track.turned() {
        turn++
        ready.clear()
        coming = null
        first = true
        until = null
    }

    private fun Track.wants() = !unread.isNullOrEmpty() && ready.size < AHEAD

    /** The next ones are ready at once when they still are unpacked */
    private fun Track.fill() {
        while (wants()) {
            ready += unread?.firstOrNull()?.shown ?: return
            take()
        }
    }

    private fun unpack(track: Track) {
        val pictures = track.pictures ?: return
        if (track.busy) return
        track.fill()
        if (!track.wants()) return
        track.busy = true
        worker.execute {
            do {
                val more = try {
                    unpackOne(track, pictures)
                } catch (e: OutOfMemoryError) {
                    // (that picture is left out. The one after it can't count on it, and a player that waits for it needn't)
                    synchronized(this) {
                        track.last = null
                        track.coming = null
                        lock.notifyAll()
                    }
                    true
                }
            } while (more)
        }
    }

    /** On [worker]. False when there is nothing more to do for now. */
    private fun unpackOne(track: Track, pictures: VeraPictures): Boolean {
        val line: Line
        val turn: Int
        val load: Int
        val before: List<Line>?
        val setup: Map<Int, ByteArray>
        synchronized(this) {
            track.fill()
            val next = if (track.wants()) track.take() else null
            if (next == null) {
                track.busy = false
                lock.notifyAll()
                return false
            }
            line = next
            track.coming = next
            turn = track.turn
            load = line.load
            before = track.before(line)
            setup = (before?.firstOrNull() ?: line).setup
            track.last = line
        }
        if (before != null) {
            pictures.reset()
            setup.values.forEach { pictures.unpack(it, line.start, show = false) }
            before.forEach { pictures.unpack(it.data, it.start, show = false) }
        }
        val out = pictures.unpack(line.data, line.start, show = true)
        synchronized(this) {
            // (one that has loaded again since may look different now)
            if (line.load == load) track.keep(line, out)
            if (track.turn == turn) {
                track.ready += out
                track.coming = null
                lock.notifyAll()
            }
        }
        return true
    }

    /** [line] stays unpacked as [out]. Without room for all, what the video passed a while ago goes first, then what is furthest
     *  ahead (never the next ones: after each jump back all of them are read in order, and none would be there) */
    private fun Track.keep(line: Line, out: List<Line>) {
        // (turned off or gone meanwhile)
        if (unread == null || out.isEmpty() || lines[line.start]?.any { it === line } != true) return
        forget(line)
        line.shown = out
        shownBytes += out.sumOf { it.data.size }
        while (shownBytes > mostShown) {
            val all = lines.values.flatten().filter { it.shown != null }
            forget(all.first().takeIf { it.start < video - SHOWN_BEHIND } ?: all.last())
        }
    }

    private fun Track.forget(line: Line) {
        line.shown?.let { out -> shownBytes -= out.sumOf { it.data.size } }
        line.shown = null
    }

    /** The bytes of what is new in [lasts] */
    private fun Track.hears(lasts: Map<Int, ByteArray>): Int {
        val new = lasts.filter { (about, data) -> !data.contentEquals(lasting[about]) }
        if (new.isEmpty()) return 0
        // (a map of its own: the lines before have the one there was)
        val all = LinkedHashMap(lasting)
        for ((about, data) in new) { all.remove(about); all[about] = data }
        var size = all.values.sumOf { it.size }
        val oldest = all.values.iterator()
        while (size > LASTING) { size -= oldest.next().size; oldest.remove() }
        lasting = all
        return new.values.sumOf { it.size }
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
        video = now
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
                which(line).also { if (it) { forget(line); bytes -= line.size; this@VeraTextTracks.bytes -= line.size } }
            }
            if (at.isEmpty()) times.remove()
        }
    }

    private companion object {
        /** More than the player keeps of the picture behind it, for "back 10 seconds" */
        const val BEHIND = 60_000_000L
        const val PICTURE = 250_000L
        /** How far behind the video a picture stays unpacked for sure when there isn't room for all */
        const val SHOWN_BEHIND = 30_000_000L
        /** The most that lasts for a track: far more than a file says, unless it's broken */
        const val LASTING = 256 shl 10
        /** How many pictures wait unpacked */
        const val AHEAD = 4
        /** The longest a paused player waits after a turn, for all that has started together. ExoPlayer gives up on a release after
         *  500 ms, and that needs the same thread. */
        const val FIRST_NS = 200_000_000L
    }
}
