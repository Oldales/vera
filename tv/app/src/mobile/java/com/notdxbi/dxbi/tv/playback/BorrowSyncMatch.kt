package com.notdxbi.dxbi.tv.playback

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * How far apart two sounds of one film are, though they speak other languages: music, steps and doors are the same in both. It
 * compares where the sound gets louder in twelve bands, as Harbor does (MIT, NOTICE.md). Nothing of Android in it. The numbers were
 * set by a prototype on made-up and 87 real pairs: don't tune them on one film. One window alone proves nothing
 * (`BorrowSyncSpec.lean`, section 4).
 */
object BorrowSyncMatch {
    const val RATE = 8000
    /** What is compared at once, and how much more of the copy is heard on either side */
    const val WINDOW_S = 20
    const val MARGIN_S = 2
    /** How far either way it's looked for */
    const val SEARCH_MS = 1500

    /** Why a window says nothing. [OUTSIDE]: it fits best at the search's edge, so the right place is further off. */
    enum class Miss { QUIET, OUTSIDE, UNCLEAR }

    /** [offMs]: the copy has the same sound this much later (below 0: earlier). [clear]: how far the place stood out. */
    class Hit(val offMs: Double, val clear: Double, val alike: Double)

    class Look(val hit: Hit?, val miss: Miss?)

    /** [copy] is [marginMs] longer than [video] on either side; both at [RATE]. [searchMs]: how far either way it's looked for. */
    fun look(video: FloatArray, copy: FloatArray, searchMs: Long = SEARCH_MS.toLong(), marginMs: Long = MARGIN_S * 1000L): Look {
        if (!speaks(video) || !speaks(copy)) return Look(null, Miss.QUIET)
        val win = even(onsets(video))
        val all = even(onsets(copy))
        val centre = (marginMs * PER_S / 1000).toInt()
        val reach = (searchMs * PER_S / 1000).toInt()
        val from = max(0, centre - reach)
        val to = min(all.frames - win.frames, centre + reach)
        if (win.frames == 0 || to < from) return Look(null, Miss.UNCLEAR)
        val peak = peak(alike(all, win, from, to), PER_S / 2) ?: return Look(null, Miss.UNCLEAR)
        val stands = peak.clear >= CLEAR && peak.best >= ALIKE && peak.best >= OVER_SECOND * max(peak.second, 1e-9)
        if (peak.edge) return Look(null, if (stands) Miss.OUTSIDE else Miss.UNCLEAR)
        if (!stands) return Look(null, Miss.UNCLEAR)
        return Look(Hit((from + peak.at - centre) * 1000.0 / PER_S, peak.clear, peak.best), null)
    }

    /**
     * [video] goes with [left] at its beginning and with [right] at its end: the copy, from where it would be with the one shift and with
     * the other, [SIDE_MS] longer on both sides. [gapMs]: how much of the video the copy lacks in between. Where the first ends, in
     * milliseconds: one place, or from the first to the last that's nearly as good. null: that's anywhere. Quiet is like quiet
     * anywhere, so only what's more alike here than a bit to the side counts.
     */
    fun cut(video: FloatArray, left: FloatArray, right: FloatArray, gapMs: Long): LongRange? {
        val win = even(onsets(video))
        val gap = (gapMs * PER_S / 1000).toInt()
        val side = SIDE_MS * PER_S / 1000
        if (win.frames <= gap) return null
        fun like(copy: FloatArray): DoubleArray? {
            val all = onsets(copy)
            if (all.frames < win.frames + 2 * side) return null
            fun at(off: Int): DoubleArray {
                val part = even(Bands(win.frames, all.values.copyOfRange((side + off) * BANDS, (side + off + win.frames) * BANDS)))
                return DoubleArray(win.frames) { f -> (0 until BANDS).sumOf { b -> win.values[f * BANDS + b].toDouble() * part.values[f * BANDS + b] } / BANDS }
            }
            val here = at(0)
            for (off in SIDES) { val there = at(off * PER_S / 1000); for (f in here.indices) here[f] -= there[f] / SIDES.size }
            return here
        }
        val a = like(left) ?: return null
        val b = like(right) ?: return null
        val score = DoubleArray(win.frames - gap + 1)
        var sum = (gap until win.frames).sumOf { b[it] }
        for (c in score.indices) {
            score[c] = sum
            if (c < score.size - 1) sum += a[c] - b[c + gap]
        }
        val best = score.indices.maxBy { score[it] }
        val good = score.indices.filter { score[it] >= score[best] - CUT_CLEAR }
        fun ms(frames: Int) = frames * 1000L / PER_S
        val wide = ms(good.last() - good.first())
        return if (wide > CUT_WIDE_MS) null else if (wide <= CUT_SURE_MS) ms(best)..ms(best) else ms(good.first())..ms(good.last())
    }

    /** Neither silence nor a hum */
    internal fun speaks(sound: FloatArray): Boolean {
        if (sound.size < RATE) return false
        var all = 0.0
        for (v in sound) all += v.toDouble() * v
        if (sqrt(all / sound.size) < 1e-3) return false
        val size = RATE / 4
        val loud = DoubleArray(sound.size / size) { b ->
            var sum = 0.0
            for (i in b * size until (b + 1) * size) sum += sound[i].toDouble() * sound[i]
            sqrt(sum / size)
        }
        val mean = loud.average()
        return sqrt(loud.sumOf { (it - mean) * (it - mean) } / loud.size) / max(mean, 1e-9) >= 0.10
    }

    /** [BANDS] numbers for each hundredth of a second */
    internal class Bands(val frames: Int, val values: FloatArray)

    private val WINDOW = DoubleArray(SIZE) { 0.5 - 0.5 * cos(2 * PI * it / (SIZE - 1)) }
    /** Where each band begins, in steps of the spectrum, and where the last one ends */
    private val EDGES = IntArray(BANDS + 1) { Math.rint(100.0 * 36.0.pow(it / BANDS.toDouble()) / (RATE / SIZE.toDouble())).toInt() }

    /** How much louder each band got since the frame before */
    internal fun onsets(sound: FloatArray): Bands {
        if (sound.size < SIZE) return Bands(0, FloatArray(0))
        val frames = 1 + (sound.size - SIZE) / HOP
        val out = FloatArray(frames * BANDS)
        val re = DoubleArray(SIZE)
        val im = DoubleArray(SIZE)
        val fft = Fft(SIZE)
        val before = DoubleArray(BANDS)
        fun level(frame: Int, power: (Int) -> Double) {
            for (b in 0 until BANDS) {
                val first = EDGES[b]
                val last = min(SIZE / 2, max(first + 1, EDGES[b + 1]))
                var sum = 0.0
                for (k in first until last) sum += power(k)
                val level = ln(sum + 1e-7)
                if (frame > 0) out[frame * BANDS + b] = max(0.0, level - before[b]).toFloat()
                before[b] = level
            }
        }
        // (two frames in one go: one as the real part, one as the imaginary)
        for (frame in 0 until frames step 2) {
            val two = frame + 1 < frames
            for (i in 0 until SIZE) {
                re[i] = sound[frame * HOP + i] * WINDOW[i]
                im[i] = if (two) sound[(frame + 1) * HOP + i] * WINDOW[i] else 0.0
            }
            fft.run(re, im)
            level(frame) { k -> val a = re[k] + re[-k and SIZE - 1]; val b = im[k] - im[-k and SIZE - 1]; (a * a + b * b) / 4 }
            if (two) level(frame + 1) { k -> val a = im[k] + im[-k and SIZE - 1]; val b = re[-k and SIZE - 1] - re[k]; (a * a + b * b) / 4 }
        }
        return Bands(frames, out)
    }

    /** Each band with its mean at 0 and spread 1 */
    internal fun even(of: Bands): Bands {
        val out = FloatArray(of.values.size)
        for (b in 0 until BANDS) {
            var mean = 0.0
            for (f in 0 until of.frames) mean += of.values[f * BANDS + b]
            mean /= of.frames
            var spread = 0.0
            for (f in 0 until of.frames) spread += (of.values[f * BANDS + b] - mean).let { it * it }
            spread = max(sqrt(spread / of.frames), 1e-9)
            for (f in 0 until of.frames) out[f * BANDS + b] = ((of.values[f * BANDS + b] - mean) / spread).toFloat()
        }
        return Bands(of.frames, out)
    }

    /** How alike [win] and [all] are with [win] at each frame from [from] to [to] */
    private fun alike(all: Bands, win: Bands, from: Int, to: Int): DoubleArray {
        val long = to - from + win.frames
        var size = 1
        while (size < long + win.frames) size *= 2
        val fft = Fft(size)
        val sumRe = DoubleArray(size)
        val sumIm = DoubleArray(size)
        val aRe = DoubleArray(size)
        val aIm = DoubleArray(size)
        val bRe = DoubleArray(size)
        val bIm = DoubleArray(size)
        // (two bands in one go: what they'd have with each other only shows in the imaginary part)
        for (b in 0 until BANDS step 2) {
            for (x in arrayOf(aRe, aIm, bRe, bIm)) x.fill(0.0)
            for (f in 0 until long) { aRe[f] = all.values[(from + f) * BANDS + b].toDouble(); aIm[f] = all.values[(from + f) * BANDS + b + 1].toDouble() }
            for (f in 0 until win.frames) { bRe[f] = win.values[f * BANDS + b].toDouble(); bIm[f] = win.values[f * BANDS + b + 1].toDouble() }
            fft.run(aRe, aIm)
            fft.run(bRe, bIm)
            for (k in 0 until size) {
                sumRe[k] += aRe[k] * bRe[k] + aIm[k] * bIm[k]
                sumIm[k] += aIm[k] * bRe[k] - aRe[k] * bIm[k]
            }
        }
        // (backwards is forwards with the parts swapped)
        fft.run(sumIm, sumRe)
        val energy = DoubleArray(long + 1)
        for (f in 0 until long) {
            var sum = 0.0
            for (b in 0 until BANDS) sum += all.values[(from + f) * BANDS + b].toDouble().let { it * it }
            energy[f + 1] = energy[f] + sum
        }
        val own = sqrt(win.values.sumOf { it.toDouble() * it })
        return DoubleArray(to - from + 1) { k ->
            sumRe[k] / size / max(sqrt(max(energy[k + win.frames] - energy[k], 1e-9)) * own, 1e-9)
        }
    }

    private class Peak(val at: Double, val best: Double, val second: Double, val clear: Double, val edge: Boolean)

    /** The highest place, and how far it stands out from everything more than [near] away from it */
    private fun peak(of: DoubleArray, near: Int): Peak? {
        if (of.size < 3) return null
        val k = of.indices.maxBy { of[it] }
        val side = of.indices.filter { abs(it - k) > near }
        if (side.isEmpty()) return null
        val mean = side.sumOf { of[it] } / side.size
        val spread = max(sqrt(side.sumOf { (of[it] - mean) * (of[it] - mean) } / side.size), 1e-12)
        var at = k.toDouble()
        val edge = k == 0 || k == of.size - 1
        if (!edge) {
            val bend = of[k - 1] - 2 * of[k] + of[k + 1]
            if (bend < 0) at += (0.5 * (of[k - 1] - of[k + 1]) / bend).coerceIn(-0.5, 0.5)
        }
        return Peak(at, of[k], max(0.0, side.maxOf { of[it] }), (of[k] - mean) / spread, edge)
    }

    private class Fft(private val size: Int) {
        private val cos = DoubleArray(size / 2) { cos(2 * PI * it / size) }
        private val sin = DoubleArray(size / 2) { -sin(2 * PI * it / size) }

        fun run(re: DoubleArray, im: DoubleArray) {
            var j = 0
            for (i in 1 until size) {
                var bit = size shr 1
                while (j and bit != 0) { j = j xor bit; bit = bit shr 1 }
                j = j xor bit
                if (i < j) {
                    re[i].let { re[i] = re[j]; re[j] = it }
                    im[i].let { im[i] = im[j]; im[j] = it }
                }
            }
            var half = 1
            while (half < size) {
                val step = size / (2 * half)
                for (from in 0 until size step 2 * half) for (k in 0 until half) {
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

    // ---- Several windows together

    /** [placeMs]: where in the video it began */
    class Window(val placeMs: Long, val look: Look)

    /** What [LOT] windows say together. [why]: null when they agree. */
    class Verdict(val offMs: Double?, val clear: Double, val spreadMs: Double, val agree: Int, val why: String?)

    fun verdict(of: List<Window>): Verdict {
        val hits = of.mapNotNull { w -> w.look.hit?.let { w.placeMs to it } }
        val best = hits.map { (_, a) -> hits.filter { (_, b) -> abs(a.offMs - b.offMs) <= CLOSE_MS } }.maxByOrNull { it.size }.orEmpty()
        val clear = median(best.map { it.second.clear }) ?: 0.0
        val far = if (best.isEmpty()) 0 else best.maxOf { it.first } - best.minOf { it.first }
        val spread = if (best.isEmpty()) 0.0 else best.maxOf { it.second.offMs } - best.minOf { it.second.offMs }
        val why = when {
            of.size < AGREE -> "few"
            best.size >= AGREE && far < FAR_MS -> "near"
            best.size >= AGREE && clear < CLEAR_TOGETHER -> "unclear"
            best.size >= AGREE -> null
            hits.size >= AGREE -> "apart"
            else -> of.mapNotNull { it.look.miss }.groupingBy { it }.eachCount().maxByOrNull { it.value }!!.key.name.lowercase(java.util.Locale.ROOT)
        }
        return Verdict(if (why == null) median(best.map { it.second.offMs }) else null, clear, spread, best.size, why)
    }

    private fun median(of: List<Double>): Double? = of.sorted().let { if (it.isEmpty()) null else (it[(it.size - 1) / 2] + it[it.size / 2]) / 2 }

    /** Windows that are judged together, and how many have to agree, how closely and over how much of the video */
    const val LOT = 5
    const val AGREE = 3
    const val CLOSE_MS = 30.0
    const val FAR_MS = 120_000L

    private const val BANDS = 12
    private const val SIZE = 256
    private const val HOP = 80
    private const val PER_S = RATE / HOP
    private const val CLEAR = 8.0
    private const val CLEAR_TOGETHER = 9.5
    private const val ALIKE = 0.08
    private const val OVER_SECOND = 1.28
    const val SIDE_MS = 1300
    private val SIDES = intArrayOf(-1300, -700, -350, 350, 700, 1300)
    private const val CUT_CLEAR = 3.0
    private const val CUT_WIDE_MS = 8_000L
    private const val CUT_SURE_MS = 1_000L
}
