package com.notdxbi.dxbi.tv.playback

import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import java.io.IOException
import java.util.concurrent.locks.LockSupport
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.roundToLong
import kotlin.math.sin

/** How the video's own sound comes to the mixer, so how the other copy's has to be too */
data class MixShape(val rate: Int, val channels: Int) {
    fun frames(us: Long): Long = (us * rate / 1e6).roundToLong()
    fun us(frames: Long): Long = frames * 1_000_000 / rate
    val fade: Int get() = rate * BorrowMixRules.FADE_MS / 1000
}

/**
 * The last few seconds of a copy's decoded sound, by where in the video they belong ([BorrowMap]), in frames. One thread writes, the
 * player's sound thread reads. Before the video's beginning there's silence: that's only heard where the viewer moved it.
 */
class MixRing(val shape: MixShape, private val size: Int = shape.rate * SECONDS) {
    private val samples = ShortArray(size * shape.channels)
    @get:Synchronized
    var from = 0L
        private set
    @get:Synchronized
    var to = 0L
        private set
    val empty: Boolean
        @Synchronized get() = to <= from

    /** Frames without a gap from [at] on */
    @Synchronized
    fun there(at: Long): Int = if (to <= from || at >= to || at < from && from > 0) 0 else (to - at).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()

    @Synchronized
    fun holds(at: Long): Boolean = to > from && at in from..to

    /** As many of [frames] from [at] on as there are, to [into]; how many that was */
    @Synchronized
    fun read(at: Long, frames: Int, into: ShortArray): Int {
        val n = minOf(frames, there(at))
        var done = 0
        if (n > 0 && at < 0) {
            done = minOf(n.toLong(), -at).toInt()
            into.fill(0, 0, done * shape.channels)
        }
        while (done < n) {
            val p = ((at + done) % size).toInt()
            val run = minOf(n - done, size - p)
            samples.copyInto(into, done * shape.channels, p * shape.channels, (p + run) * shape.channels)
            done += run
        }
        return n
    }

    /** Begins anew at [at] */
    @Synchronized
    fun restart(at: Long) { from = max(0, at); to = from }

    /** The last [frames] go down to silence: a hole follows */
    @Synchronized
    fun soften(frames: Int) {
        val n = minOf(frames.toLong(), to - from).toInt()
        for (f in 0 until n) {
            val p = ((to - n + f) % size).toInt() * shape.channels
            for (c in 0 until shape.channels) samples[p + c] = (samples[p + c] * (n - 1 - f) / n).toShort()
        }
    }

    /** What follows on; null: silence, for a hole too short for the video's own ([BorrowMixRules.silent]) */
    @Synchronized
    fun add(more: ShortArray?, skip: Int, frames: Int) {
        var done = 0
        while (done < frames) {
            val p = (to % size).toInt()
            val run = minOf(frames - done, size - p)
            if (more == null) samples.fill(0, p * shape.channels, (p + run) * shape.channels)
            else more.copyInto(samples, p * shape.channels, (skip + done) * shape.channels, (skip + done + run) * shape.channels)
            done += run
            to += run
        }
        from = max(from, to - size)
    }

    companion object { const val SECONDS = 4 }
}

/**
 * Sound of one kind as another: other channels, then another rate. What adds up to too much is rounded off softly. The frames that
 * come out are where those that went in were: frame n of them is at n / [out]'s rate after the first. [num] of its time goes into
 * [den]: a copy that runs a thousandth slower is played a thousandth faster.
 */
class MixChange(private val rate: Int, private val channels: Int, private val out: MixShape, num: Int = 1, den: Int = 1) {
    private val gains = matrix(channels, out.channels)
    private val same = channels == out.channels
    private val up: Int
    private val down: Int
    init {
        val from = rate.toLong() * num
        val to = out.rate.toLong() * den
        var a = from
        var b = to
        while (b != 0L) { val c = a % b; a = b; b = c }
        up = (to / a).toInt()
        down = (from / a).toInt()
    }
    /** Frames on each side of a new one that make it */
    private val half = if (up == down) 0 else HALF * max(1, ceil(down.toDouble() / up - LITTLE).toInt())
    /** Places between two frames that [filter] knows. With more than that the nearest is as good. */
    private val rows = minOf(up, ROWS)
    private val filter = if (half == 0) FloatArray(0) else table(rows, minOf(1.0, up.toDouble() / down), half)
    /** The end of what went in, before it a side of silence */
    private var kept = FloatArray(half * out.channels)
    /** Which frame that went in is the first of [kept] */
    private var keptAt = -half.toLong()
    private var made = 0L

    fun put(samples: ShortArray): ShortArray {
        if (same && half == 0) return samples
        val frames = samples.size / channels
        val n = out.channels
        val all = FloatArray(kept.size + frames * n)
        kept.copyInto(all)
        for (f in 0 until frames) for (o in 0 until n) {
            var v = 0f
            if (same) v = samples[f * channels + o].toFloat()
            else for (c in 0 until channels) v += samples[f * channels + c] * gains[o * channels + c]
            all[kept.size + f * n + o] = v
        }
        if (half == 0) return ShortArray(all.size) { soften(all[it]) }
        val end = keptAt + all.size / n // (the first frame there isn't yet)
        // the last one whose right side is there: at * down / up + half < end
        val last = Math.floorDiv((end - half) * up - 1, down.toLong())
        val count = (last - this.made + 1).coerceAtLeast(0).toInt()
        val result = ShortArray(count * n)
        for (k in 0 until count) {
            val at = (this.made + k) * down
            val whole = Math.floorDiv(at, up.toLong())
            val part = Math.floorMod(at, up.toLong())
            val row = (if (rows == up) part else (part * rows + up / 2) / up).toInt() * half * 2
            val first = ((whole - half + 1 - keptAt) * n).toInt()
            for (o in 0 until n) {
                var v = 0f
                var i = first + o
                for (t in 0 until half * 2) { v += all[i] * filter[row + t]; i += n }
                result[k * n + o] = soften(v)
            }
        }
        this.made += count
        // (what the next one still needs)
        val need = Math.floorDiv(this.made * down, up.toLong()) - half + 1
        val drop = (need - keptAt).coerceIn(0, all.size.toLong() / n).toInt()
        kept = all.copyOfRange(drop * n, all.size)
        keptAt += drop
        return result
    }

    companion object {
        private const val HALF = 16
        private const val ROWS = 2048
        /** This much faster needs no wider filter */
        private const val LITTLE = 0.01
        private const val KNEE = 26_000f
        private const val LOUDEST = 32_767f
        private const val SIDE = 0.707f

        private fun soften(v: Float): Short {
            val size = abs(v)
            if (size <= KNEE) return v.roundToInt().toShort()
            val over = (size - KNEE) / (LOUDEST - KNEE)
            val soft = KNEE + (LOUDEST - KNEE) * (over / (1 + over))
            return (if (v < 0) -soft else soft).roundToInt().toShort()
        }

        /** For each of [up] places between two frames, and the next frame itself, what the frames around it count for */
        private fun table(up: Int, reach: Double, half: Int): FloatArray {
            val cut = 0.47 * reach
            val made = FloatArray((up + 1) * half * 2)
            for (p in 0..up) {
                var sum = 0.0
                for (t in 0 until half * 2) {
                    val x = t - half + 1 - p.toDouble() / up
                    val wave = if (abs(x) < 1e-9) 2 * cut else sin(2 * PI * cut * x) / (PI * x)
                    val v = wave * (0.5 + 0.5 * cos(PI * x / half)).coerceAtLeast(0.0)
                    made[p * half * 2 + t] = v.toFloat()
                    sum += v
                }
                for (t in 0 until half * 2) made[p * half * 2 + t] = (made[p * half * 2 + t] / sum).toFloat()
            }
            return made
        }

        // front left, right, centre, bass, back left, right, side left, right, one behind
        private fun speakers(channels: Int): String = when (channels) {
            1 -> "C"
            2 -> "LR"
            3 -> "LRC"
            4 -> "LRlr"
            5 -> "LRClr"
            6 -> "LRCBlr"
            7 -> "LRCBbxy"
            else -> "LRCBlrxy"
        }

        /** What of each speaker of a sound with [from] goes to each of [to]: `to * from` numbers */
        fun matrix(from: Int, to: Int): FloatArray {
            val a = speakers(from)
            val b = speakers(to)
            val made = FloatArray(from * to)
            fun give(c: Int, speaker: Char, gain: Float) { val o = b.indexOf(speaker); if (o >= 0 && o < to) made[o * from + c] += gain }
            for (c in 0 until minOf(from, a.length)) {
                val s = a[c]
                when {
                    s in b -> give(c, s, 1f)
                    to == 1 -> if (s != 'B') give(c, 'C', if (from == 2) 0.5f else if (s in "LR") 0.5f else 0.35f)
                    // (one sound for both ears is as loud in each)
                    s == 'C' -> { val g = if (from == 1) 1f else SIDE; give(c, 'L', g); give(c, 'R', g) }
                    s == 'l' || s == 'x' -> give(c, if ('l' in b) 'l' else if ('x' in b) 'x' else 'L', if ('l' in b || 'x' in b) 1f else SIDE)
                    s == 'r' || s == 'y' -> give(c, if ('r' in b) 'r' else if ('y' in b) 'y' else 'R', if ('r' in b || 'y' in b) 1f else SIDE)
                    s == 'b' -> if ('l' in b) { give(c, 'l', SIDE); give(c, 'r', SIDE) } else { give(c, 'L', 0.5f); give(c, 'R', 0.5f) }
                }
            }
            return made
        }
    }
}

/** A [CastDecoder] that is closed after use */
interface MixDecoder : CastDecoder { fun release() }

/**
 * Decodes a [BorrowTrack] beside the player, a little ahead of where the video is, on a thread of its own ([MixRing]). Times are the
 * video's, without what the viewer moved it by, in frames of [shape]: what the file has is put where the video has it
 * ([BorrowTrack.map]), piece by piece and at the video's speed. What isn't in any piece is left out, and where the video goes on
 * without one is a [hole]. [broken]: its decoder can't go on (called once, on its thread).
 */
@OptIn(UnstableApi::class)
class BorrowDonor(val track: BorrowTrack, private val make: () -> MixDecoder, private val broken: () -> Unit) {
    /** How it has to come out; null while the player's sound isn't samples */
    @Volatile var shape: MixShape? = null
    @Volatile var ring: MixRing? = null
        private set
    /** Where the mixer is */
    @Volatile private var need = 0L
    @Volatile private var closed = false
    /** Held while it takes something of [track]: once [close] is through, it takes nothing any more (`nothing_after_it_stopped`) */
    private val gate = Any()
    /** Everything the copy has from here on is decoded */
    @Volatile var ended = false
        private set

    private val thread = Thread(::run, "vera-borrowed-mix").apply { isDaemon = true }

    fun start() = thread.start()

    fun close() { synchronized(gate) { closed = true }; LockSupport.unpark(thread) }

    val over: Boolean get() = closed

    /** The last hole that was found since it began to read here, in frames */
    @Volatile private var hole = LongRange.EMPTY

    fun lacks(from: Long, to: Long): Boolean = hole.let { !it.isEmpty() && it.first < to && from <= it.last }

    /** The mixer is at [frame]. [hurry]: it lacks what comes there. */
    fun at(frame: Long, hurry: Boolean) {
        need = frame
        if (hurry) LockSupport.unpark(thread)
    }

    private fun run() {
        var decoder: MixDecoder? = null
        try {
            decoder = make()
            Reading(decoder).go()
        } catch (e: Exception) { // (Media3's decoders throw kinds of their own; the video has its own sound to go on with)
            Log.w(BorrowLog.TAG, "the mixed sound can't be decoded: ${e.javaClass.simpleName}")
            if (!closed) broken()
        } catch (e: OutOfMemoryError) {
            Log.w(BorrowLog.TAG, "no memory to mix a sound")
            if (!closed) broken()
        } finally {
            closed = true
            decoder?.release()
        }
    }

    /** (on the thread) */
    private inner class Reading(private val decoder: MixDecoder) {
        private var turn = -1
        /** Where the track began to be read, and whether the mixer has come near there since: after a jump it still says the old place */
        private var asked = 0L
        private var met = false
        private var map = BorrowMap.NONE
        /** The one that [change] is for */
        private var piece: BorrowMap.Piece? = null
        /** What comes next follows on another piece */
        private var splice = false
        /** Where in the file the next piece begins, when that isn't yet */
        private var skipUs = Long.MIN_VALUE
        private var change: MixChange? = null
        private var rate = 0
        private var channels = 0
        /** Since [firstUs] of the file, [taken] frames went in; the next one that comes out goes to [next] */
        private var firstUs = 0L
        private var taken = 0L
        private var next = 0L
        /** Pieces in a row whose times aren't where counting puts them; they're [held] back until it's known whether that stays */
        private var slipped = 0
        private val held = ArrayList<CastPcm>()

        fun go() {
            while (!closed) {
                val shape = shape
                if (shape == null) { rest(); continue }
                var ring = ring
                if (ring == null || ring.shape != shape) {
                    ring = MixRing(shape)
                    hole = LongRange.EMPTY
                    this@BorrowDonor.ring = ring
                    // (what was read already has to come once more)
                    synchronized(gate) { if (closed) return; if (turn >= 0) track.again() }
                    turn = -1
                }
                val now = track.turn
                if (now != turn) begin(now, ring, shape)
                else if (track.map !== map) { learn(track.map, ring, shape); continue }
                val here = here(shape)
                val lack = met && here > ring.to
                val from = if (ring.holds(here)) here else ring.from
                if (!lack && !ring.empty && ring.to >= from + AHEAD_S * shape.rate) { drain(ring, shape); rest(); continue }
                val s = synchronized(gate) {
                    if (closed) return
                    val anew = lack || ring.empty
                    track.take(turn, if (anew) map.toFile(shape.us(here - shape.rate / 10)) else skipUs, going = !anew)
                }
                if (s != null) {
                    ended = false
                    decoder.put(s.timeUs, s.data)
                    drain(ring, shape)
                } else {
                    if (!ended && track.finished(turn)) {
                        decoder.finish()
                        ended = true
                    }
                    drain(ring, shape)
                    if (ended) release(ring, shape)
                    rest()
                }
            }
        }

        private fun rest() = LockSupport.parkNanos(REST_NS)

        private fun here(shape: MixShape): Long {
            val at = need
            if (!met && at >= asked - shape.rate / 2 && at <= asked + 3L * shape.rate) met = true
            return if (met) at else asked
        }

        private fun begin(now: Int, ring: MixRing, shape: MixShape) {
            turn = now
            asked = shape.frames(track.askedUs)
            met = false
            ended = false
            decoder.reset()
            map = track.map
            rate = 0
            piece = null
            splice = false
            skipUs = Long.MIN_VALUE
            slipped = 0
            held.clear()
            // (what's there goes on; the same sound read once more is passed over)
            if (!ring.holds(asked)) ring.restart(0)
            // (it's known at once that nothing comes there)
            val at = shape.us(asked)
            hole = if (map.known(at)) LongRange.EMPTY else map.piece(map.toFile(at))?.let { asked until shape.frames(it.fromUs) } ?: LongRange.EMPTY
        }

        /** More is known of how the file goes with the video. Where that says the same for what's here, it isn't noticed. */
        private fun learn(new: BorrowMap, ring: MixRing, shape: MixShape) {
            val old = map
            fun same(from: Long, to: Long) = new.same(old, shape.us(from), shape.us(to))
            val stays = ring.empty || same(ring.from, ring.to)
            if (!stays) ring.restart(0)
            else if (hole.isEmpty() || same(hole.first, hole.last + 1)) {
                map = new
                piece = piece?.let { was ->
                    new.piece(firstUs + taken * 1_000_000 / rate)?.takeIf { it.laterUs == was.laterUs && new.num == old.num && new.den == old.den }
                }
                return
            }
            synchronized(gate) { if (!closed) track.again() }
        }

        private fun drain(ring: MixRing, shape: MixShape) {
            while (!closed && track.turn == turn) add(decoder.take() ?: return, ring, shape)
        }

        private fun add(pcm: CastPcm, ring: MixRing, shape: MixShape) {
            if (pcm.channels < 1 || pcm.rate < 1 || pcm.samples.isEmpty()) return
            if (rate == 0 || rate != pcm.rate || channels != pcm.channels) {
                release(ring, shape)
                start(pcm)
                return put(pcm, ring, shape)
            }
            // (files round their times, so it goes by counting: `place`, `torn` and `placed` in the proof)
            val counted = taken + held.sumOf { it.samples.size / it.channels }
            val off = abs(pcm.timeUs - (firstUs + counted * 1_000_000 / rate))
            slipped = BorrowMixRules.row(off, slipped)
            if (BorrowMixRules.torn(off, slipped)) {
                val all = held + pcm
                held.clear()
                slipped = 0
                start(all.first())
                put(all.first(), ring, shape)
                for (i in 1 until all.size) add(all[i], ring, shape)
            } else if (slipped > 0) held += pcm
            else {
                release(ring, shape)
                put(pcm, ring, shape)
            }
        }

        /** What was held back follows on after all */
        private fun release(ring: MixRing, shape: MixShape) {
            slipped = 0
            for (p in held) put(p, ring, shape)
            held.clear()
        }

        /** From [pcm] on it's counted anew */
        private fun start(pcm: CastPcm) {
            rate = pcm.rate
            channels = pcm.channels
            firstUs = pcm.timeUs
            taken = 0
            piece = null
        }

        /** Each part of it to where the video has it */
        private fun put(pcm: CastPcm, ring: MixRing, shape: MixShape) {
            val frames = pcm.samples.size / channels
            var at = 0
            while (at < frames) {
                val us = firstUs + (taken + at) * 1_000_000 / rate
                val here = map.piece(us)
                val next = if (here == null) map.next(us) else null
                val end = if (here != null) map.fileTo(here) else next?.let(map::fileFrom) ?: Long.MAX_VALUE
                // (as many as begin before that)
                val till = if (end - us > (frames - at + 1L) * 1_000_000 / rate) frames
                    else (Math.floorDiv((end - firstUs) * rate + 999_999, 1_000_000L) - taken).coerceIn(at + 1L, frames.toLong()).toInt()
                if (here == null) {
                    if (piece != null) splice = true
                    piece = null
                    skipUs = if (next == null) Long.MIN_VALUE else end
                    if (next != null) {
                        val from = if (ring.empty) asked else ring.to
                        val to = shape.frames(next.fromUs)
                        if (!BorrowMixRules.silent(shape.rate, to - from)) hole = from until to
                    }
                } else {
                    if (here !== piece) {
                        if (piece != null) splice = true
                        piece = here
                        skipUs = Long.MIN_VALUE
                        change = MixChange(rate, channels, shape, map.num, map.den)
                        this.next = shape.frames(map.toVideo(here, us))
                    }
                    lay(change!!.put(if (at == 0 && till == frames) pcm.samples else pcm.samples.copyOfRange(at * channels, till * channels)), ring, shape)
                }
                at = till
            }
            taken += frames
        }

        private fun lay(more: ShortArray, ring: MixRing, shape: MixShape) {
            val frames = more.size / shape.channels
            if (frames == 0) return
            if (ring.empty) {
                // (just after a jump a moment of silence isn't noticed, and the video's own for that long would be)
                val soon = next > asked && BorrowMixRules.silent(shape.rate, next - asked)
                if (next > asked && !soon) hole = asked until next
                ring.restart(if (soon) asked else next)
            }
            val gap = next - ring.to
            val soft = shape.rate * BorrowMixRules.SOFT_MS / 1000
            if (gap > 0 && !BorrowMixRules.silent(shape.rate, gap)) {
                // (the copy has nothing there: the video's own is heard until it does. First the mixer has to be through with what's here.)
                hole = ring.to until next
                while (!closed && track.turn == turn && this@BorrowDonor.shape == shape && here(shape) < ring.to) rest()
                ring.restart(next)
            } else {
                // (times that are rounded leave a few frames, which nobody hears. Another place in the copy would click.)
                if (gap > soft || splice && gap > -soft) {
                    ring.soften(soft)
                    rise(more, shape.channels, soft)
                }
                if (gap > 0) ring.add(null, 0, gap.toInt())
            }
            splice = false
            val skip = (ring.to - next).coerceIn(0, frames.toLong()).toInt()
            ring.add(more, skip, frames - skip)
            next += frames
        }

        /** The first [frames] of [samples] come up from silence */
        private fun rise(samples: ShortArray, channels: Int, frames: Int) {
            val n = minOf(frames, samples.size / channels)
            for (i in 0 until n * channels) samples[i] = (samples[i] * (i / channels) / n).toShort()
        }
    }

    private companion object {
        const val AHEAD_S = 2
        const val REST_NS = 25_000_000L
    }
}
