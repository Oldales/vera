package com.notdxbi.dxbi.tv.playback

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Vera: the sound of a video's last minutes, as 32 yes-or-no signs for each sixteenth of a second: whether a tone got louder
 * against the one above it since the moment before. It's the music that stays in them, whatever the file's format or loudness; what was
 * said can't be heard from it. The last step ends where the video does.
 */
class EndingPrint(val signs: IntArray, val state: ByteArray) {
    constructor(steps: Int) : this(IntArray(steps), ByteArray(steps))

    val steps: Int get() = signs.size

    companion object {
        const val UNHEARD: Byte = 0
        const val QUIET: Byte = 1
        const val LOUD: Byte = 2
    }
}

/**
 * Where the credits start, by the ending two episodes of a show share (rules and proofs: `vera/proofs/EndingTuneSpec.lean`).
 * Most shows have the same music there. What two episodes have in common and lasts until the end of both is their credits.
 */
object EndingTune {
    const val RATE = 8000
    const val PER_S = 16
    const val HOP = RATE / PER_S
    /** The sound one step looks at */
    const val WINDOW = 4096
    /** How much of the end is kept, and at most this part of a short video: credits before that don't count anyway (`VERA_CREDITS_FROM`) */
    const val KEPT_S = 240
    const val KEPT_PART = 0.4

    /** Places are compared 8 s at a time; of their signs at most 35 in 100 may differ (chance: 50) */
    private const val LOOK = 8 * PER_S
    private const val MOST = (LOOK * 32 * 35) / 100
    /** What a silent or unheard step counts as: more than may differ */
    private const val NOTHING = 19
    private const val NEAR_END = 15 * PER_S
    private const val BEFORE = 8 * PER_S
    private const val SHORTEST = 15 * PER_S
    private const val SILENT = 0.002

    private val EDGES = IntArray(34) { Math.rint(300 * (2000 / 300.0).pow(it / 33.0) / RATE * WINDOW).toInt() }
    private val SHAPE = DoubleArray(WINDOW) { 0.5 - 0.5 * cos(2 * PI * it / (WINDOW - 1)) }

    /** A print's length for a video this long: 0 when it's too short for one */
    fun steps(durationMs: Long): Int {
        val kept = min(KEPT_S * 1000.0, durationMs * KEPT_PART)
        return max(0, ((kept - WINDOW * 1000.0 / RATE) * PER_S / 1000).toInt() + 1)
    }

    /** Where step [step] of a print of [steps] begins in the video, in microseconds */
    fun stepUs(durationMs: Long, steps: Int, step: Int): Long =
        durationMs * 1000 - WINDOW * 1_000_000L / RATE - (steps - 1 - step) * 1_000_000L / PER_S

    /** How much sound [steps] steps need: a step more before the first, which it's compared with */
    fun samples(steps: Int): Int = steps * HOP + WINDOW

    /** Writes the signs of [sound] ([samples] long, from one step before [at]) at [at] in [into] */
    fun listen(sound: FloatArray, into: EndingPrint, at: Int) {
        val count = min((sound.size - WINDOW) / HOP, into.steps - at)
        val re = DoubleArray(WINDOW)
        val im = DoubleArray(WINDOW)
        var last = DoubleArray(33)
        var now = DoubleArray(33)
        val louder = DoubleArray(33)
        for (step in -1 until count) {
            val from = (step + 1) * HOP
            var power = 0.0
            for (i in 0 until WINDOW) {
                val v = sound[from + i].toDouble()
                power += v * v
                re[i] = v * SHAPE[i]
                im[i] = 0.0
            }
            FFT.run(re, im)
            for (b in 0 until 33) {
                var sum = 0.0
                for (k in EDGES[b] until max(EDGES[b] + 1, EDGES[b + 1])) sum += re[k] * re[k] + im[k] * im[k]
                now[b] = ln(sum + 1e-9)
            }
            if (step >= 0) {
                for (b in 0 until 33) louder[b] = now[b] - last[b]
                var signs = 0
                for (b in 0 until 32) if (louder[b + 1] - louder[b] > 0) signs = signs or (1 shl b)
                into.signs[at + step] = signs
                into.state[at + step] = if (sqrt(power / WINDOW) > SILENT) EndingPrint.LOUD else EndingPrint.QUIET
            }
            last = now.also { now = last }
        }
    }

    /** A stretch both have: from [from] to [to] in the one, and from [fromOld] in the other, in steps */
    class Stretch(val from: Int, val to: Int, val fromOld: Int) {
        val long: Int get() = to - from
    }

    /** The longest stretch that ends within 15 s of the end of both. [stop]: gives up with null. */
    fun longest(now: EndingPrint, old: EndingPrint, stop: () -> Boolean = { false }): Stretch? {
        var best: Stretch? = null
        for (shift in LOOK - old.steps..now.steps - LOOK) { // (a step's place in [now] is its place in [old] and this)
            if (shift and 255 == 0 && stop()) return null
            val a = max(0, shift)
            val b = max(0, -shift)
            val both = min(now.steps - a, old.steps - b)
            var sum = 0
            var from = -1
            var last = -1
            fun end() {
                val to = last + LOOK
                if (from >= 0 && now.steps - (a + to) <= NEAR_END && old.steps - (b + to) <= NEAR_END && to - from > (best?.long ?: 0)) {
                    best = Stretch(a + from, a + to, b + from)
                }
            }
            for (i in 0 until both) {
                sum += differ(now, a + i, old, b + i)
                if (i >= LOOK) sum -= differ(now, a + i - LOOK, old, b + i - LOOK)
                val at = i - LOOK + 1
                if (at < 0 || sum >= MOST) continue
                // (not alike for over 8 s: another stretch)
                if (from >= 0 && at - last > LOOK) {
                    end()
                    from = -1
                }
                if (from < 0) from = at
                last = at
            }
            end()
        }
        // (its edges are inside it: it may end too early after all)
        return best?.let { sharp(now, old, it) }?.takeIf { now.steps - it.to <= NEAR_END && old.steps - (it.fromOld + it.long) <= NEAR_END }
    }

    /**
     * Its first and last moment. 8 s that are half alike pass too, so a stretch reaches up to 5 s into what's before and after it. The edge
     * is where the steps go from as different as chance to as alike as the middle of it.
     */
    private fun sharp(now: EndingPrint, old: EndingPrint, s: Stretch): Stretch {
        val by = s.from - s.fromOld
        val each = IntArray(s.long) { differ(now, s.from + it, old, s.from + it - by) }
        val inside = each.copyOfRange(min(LOOK, s.long / 3), s.long - min(LOOK, s.long / 3)).average()
        val line = (inside + 16) / 2
        fun edge(at: (Int) -> Int): Int {
            var sum = 0.0
            var least = 0.0
            var edge = 0
            for (i in 0 until min(LOOK, s.long / 2)) {
                sum += line - each[at(i)]
                if (sum < least) { least = sum; edge = i + 1 }
            }
            return edge
        }
        val first = edge { it }
        val last = edge { s.long - 1 - it }
        return Stretch(s.from + first, s.to - last, s.fromOld + first)
    }

    private fun differ(now: EndingPrint, a: Int, old: EndingPrint, b: Int): Int =
        if (now.state[a] != EndingPrint.LOUD || old.state[b] != EndingPrint.LOUD) NOTHING else Integer.bitCount(now.signs[a] xor old.signs[b])

    /**
     * It's long enough to be credits rather than a studio's jingle, and the last 8 s before it where both have sound differ: the same
     * episode once more is alike there too, and that says nothing.
     */
    fun counts(now: EndingPrint, old: EndingPrint, s: Stretch): Boolean = s.long >= SHORTEST && differs(now, s.from, old, s.fromOld)

    private fun differs(now: EndingPrint, a: Int, old: EndingPrint, b: Int): Boolean {
        var sum = 0
        var some = 0
        for (i in 1..min(a, b)) {
            val x = now.state[a - i]
            val y = old.state[b - i]
            if (x == EndingPrint.UNHEARD || y == EndingPrint.UNHEARD) return false
            if (x == EndingPrint.QUIET || y == EndingPrint.QUIET) continue
            sum += Integer.bitCount(now.signs[a - i] xor old.signs[b - i])
            if (++some == BEFORE) return sum >= MOST
        }
        return false
    }

    /** The step the credits start at, by the longest ending shared with one of [old]; null: nobody can tell */
    fun creditsFrom(now: EndingPrint, old: List<EndingPrint>, stop: () -> Boolean = { false }): Int? =
        old.mapNotNull { o -> longest(now, o, stop)?.takeIf { counts(now, o, it) } }.maxByOrNull { it.long }?.from

    private object FFT {
        private val cos = DoubleArray(WINDOW / 2) { cos(2 * PI * it / WINDOW) }
        private val sin = DoubleArray(WINDOW / 2) { -sin(2 * PI * it / WINDOW) }

        fun run(re: DoubleArray, im: DoubleArray) {
            var j = 0
            for (i in 1 until WINDOW) {
                var bit = WINDOW shr 1
                while (j and bit != 0) { j = j xor bit; bit = bit shr 1 }
                j = j xor bit
                if (i < j) {
                    re[i].let { re[i] = re[j]; re[j] = it }
                    im[i].let { im[i] = im[j]; im[j] = it }
                }
            }
            var half = 1
            while (half < WINDOW) {
                val step = WINDOW / (2 * half)
                for (from in 0 until WINDOW step 2 * half) for (k in 0 until half) {
                    val c = cos[k * step]
                    val s = sin[k * step]
                    val a = from + k
                    val b = a + half
                    val x = re[b] * c - im[b] * s
                    val y = re[b] * s + im[b] * c
                    re[b] = re[a] - x
                    im[b] = im[a] - y
                    re[a] += x
                    im[a] += y
                }
                half *= 2
            }
        }
    }
}

/**
 * The prints of the last episodes that were heard to the end, [EACH] for each show, in [dir]. Files are named by a hash of the show's id, and
 * nothing in them tells the show, the episode or who watched. Any trouble reading one means it isn't there.
 */
class EndingStore(private val dir: File) {
    /** The prints of other episodes of [show] than [episode] */
    fun others(show: String, episode: String): List<EndingPrint> = read(show).filter { it.first != hash(episode) }.map { it.second }

    fun keep(show: String, episode: String, print: EndingPrint) {
        val all = (listOf(hash(episode) to print) + read(show).filter { it.first != hash(episode) }).take(EACH)
        val out = ByteArrayOutputStream()
        DataOutputStream(out).apply {
            writeInt(VERSION)
            writeInt(all.size)
            for ((id, p) in all) {
                writeUTF(id)
                writeInt(p.steps)
                p.signs.forEach(::writeInt)
                write(p.state)
            }
        }
        dir.mkdirs()
        val file = file(show)
        val made = File(dir, file.name + ".new")
        made.writeBytes(out.toByteArray())
        // (the second try: Windows, where the tests run too, doesn't put one file over another)
        if (!made.renameTo(file) && !(file.delete() && made.renameTo(file))) {
            made.delete()
            throw IOException("the ending can't be kept")
        }
        dir.listFiles().orEmpty().sortedByDescending { it.lastModified() }.drop(SHOWS).forEach { it.delete() }
    }

    fun clear() { dir.deleteRecursively() }

    private fun read(show: String): List<Pair<String, EndingPrint>> {
        val file = file(show)
        if (!file.exists() || file.length() > MOST_BYTES) return emptyList()
        return try {
            DataInputStream(ByteArrayInputStream(file.readBytes())).run {
                if (readInt() != VERSION) return emptyList()
                List(readInt().also { require(it in 0..EACH) }) {
                    val id = readUTF()
                    val steps = readInt().also { require(it in 0..EndingTune.KEPT_S * EndingTune.PER_S) }
                    id to EndingPrint(IntArray(steps) { readInt() }, ByteArray(steps).also(::readFully))
                }
            }
        } catch (_: IOException) { // (half a file)
            emptyList()
        } catch (_: IllegalArgumentException) {
            emptyList()
        }
    }

    private fun file(show: String) = File(dir, hash(show))

    private fun hash(of: String) = MessageDigest.getInstance("SHA-256").digest(of.toByteArray()).take(16).joinToString("") { "%02x".format(it) }

    companion object {
        private const val VERSION = 1
        const val EACH = 3
        private const val SHOWS = 60
        private const val MOST_BYTES = 128 * 1024L
    }
}
