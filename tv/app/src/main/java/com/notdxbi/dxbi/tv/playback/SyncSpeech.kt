package com.notdxbi.dxbi.tv.playback

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tanh

/**
 * Vera: how likely it is that someone speaks, for each [CHUNK] samples of 16 kHz sound in one ear. This is Silero VAD v6
 * (MIT, NOTICE.md) worked out here, as its own library would add megabytes to the app: a spectrum, four small layers over it
 * and a memory of what came before. Its numbers are in assets/speech.bin ([WEIGHTS] half floats, `tools/speech-weights.py`).
 */
class SyncSpeech(weights: ByteArray) {
    private val numbers = floats(weights)
    private var from = 0
    private fun next(size: Int) = numbers.copyOfRange(from, from + size).also { from += size }

    /** Weights by input, then by place in the kernel, then by output: a silent input is skipped whole */
    private class Layer(val inputs: Int, val outputs: Int, val stride: Int, val weights: FloatArray, val bias: FloatArray)

    private val layers = listOf(129 to 128, 128 to 64, 64 to 64, 64 to 128).mapIndexed { i, (inputs, outputs) ->
        Layer(inputs, outputs, if (i == 1 || i == 2) 2 else 1, next(inputs * KERNEL * outputs), next(outputs))
    }
    /** For the layers' output and what was remembered, one after the other: the four gates' weights */
    private val gates = next(2 * HIDDEN * 4 * HIDDEN)
    private val gateBias = next(4 * HIDDEN)
    private val last = next(HIDDEN)
    private val lastBias = next(1)[0]

    private val sound = FloatArray(BEFORE + CHUNK + AFTER)
    private var said = FloatArray(HIDDEN)
    private val kept = FloatArray(HIDDEN)
    private val sums = FloatArray(4 * HIDDEN)
    private val re = FloatArray(WINDOW)
    private val im = FloatArray(WINDOW)

    init {
        require(from == WEIGHTS && numbers.size == WEIGHTS) { "the speech numbers aren't whole" }
    }

    /** What comes next doesn't follow on from what was heard last */
    fun reset() {
        sound.fill(0f)
        said.fill(0f)
        kept.fill(0f)
    }

    /** [chunk]: the next [CHUNK] samples, from -1 to 1 */
    fun hear(chunk: FloatArray): Float {
        sound.copyInto(sound, 0, CHUNK, CHUNK + BEFORE)
        chunk.copyInto(sound, BEFORE, 0, CHUNK)
        val end = BEFORE + CHUNK
        for (i in 0 until AFTER) sound[end + i] = sound[end - 2 - i]

        var data = FloatArray(FRAMES * BINS)
        for (f in 0 until FRAMES) spectrum(f * HOP, data, f * BINS)
        var frames = FRAMES
        for (layer in layers) {
            data = through(layer, data, frames)
            frames = data.size / layer.outputs
        }
        remember(data)
        var sum = lastBias
        for (i in 0 until HIDDEN) if (said[i] > 0f) sum += said[i] * last[i]
        return sigmoid(sum)
    }

    private fun through(layer: Layer, data: FloatArray, frames: Int): FloatArray {
        val out = (frames - 1) / layer.stride + 1
        val made = FloatArray(out * layer.outputs)
        for (f in 0 until out) layer.bias.copyInto(made, f * layer.outputs)
        for (f in 0 until frames) for (i in 0 until layer.inputs) {
            val x = data[f * layer.inputs + i]
            if (x == 0f) continue
            for (k in 0 until KERNEL) {
                // (this input is the k-th of the three that the output at `to` looks at)
                val at = f + 1 - k
                if (at < 0 || at % layer.stride != 0 || at / layer.stride >= out) continue
                add(made, at / layer.stride * layer.outputs, layer.weights, (i * KERNEL + k) * layer.outputs, layer.outputs, x)
            }
        }
        for (i in made.indices) if (made[i] < 0f) made[i] = 0f
        return made
    }

    private fun add(to: FloatArray, at: Int, from: FloatArray, start: Int, size: Int, times: Float) {
        for (i in 0 until size) to[at + i] += times * from[start + i]
    }

    private fun remember(input: FloatArray) {
        gateBias.copyInto(sums)
        for (i in 0 until HIDDEN) {
            if (input[i] != 0f) add(sums, 0, gates, i * 4 * HIDDEN, 4 * HIDDEN, input[i])
            if (said[i] != 0f) add(sums, 0, gates, (HIDDEN + i) * 4 * HIDDEN, 4 * HIDDEN, said[i])
        }
        val now = FloatArray(HIDDEN)
        for (i in 0 until HIDDEN) {
            // (in, out, forget, and what there is to keep)
            kept[i] = sigmoid(sums[2 * HIDDEN + i]) * kept[i] + sigmoid(sums[i]) * tanh(sums[3 * HIDDEN + i])
            now[i] = sigmoid(sums[HIDDEN + i]) * tanh(kept[i])
        }
        said = now
    }

    private fun sigmoid(x: Float) = 1f / (1f + exp(-x))

    /** How loud each tone is in [WINDOW] samples from [at] */
    private fun spectrum(at: Int, to: FloatArray, place: Int) {
        for (i in 0 until WINDOW) {
            re[TURNED[i]] = sound[at + i] * HANN[i]
            im[TURNED[i]] = 0f
        }
        var half = 1
        while (half < WINDOW) {
            val step = WINDOW / (2 * half)
            for (group in 0 until WINDOW step 2 * half) for (i in 0 until half) {
                val a = group + i
                val b = a + half
                val c = COS[i * step]
                val s = SIN[i * step]
                val x = re[b] * c + im[b] * s
                val y = im[b] * c - re[b] * s
                re[b] = re[a] - x
                im[b] = im[a] - y
                re[a] += x
                im[a] += y
            }
            half *= 2
        }
        for (i in 0 until BINS) to[place + i] = sqrt(re[i] * re[i] + im[i] * im[i])
    }

    companion object {
        const val RATE = 16_000
        const val CHUNK = 512
        private const val BEFORE = 64
        private const val AFTER = 64
        private const val WINDOW = 256
        private const val HOP = 128
        private const val FRAMES = 4
        private const val BINS = 129
        private const val KERNEL = 3
        private const val HIDDEN = 128
        const val WEIGHTS = 129 * 3 * 128 + 128 + 128 * 3 * 64 + 64 + 64 * 3 * 64 + 64 + 64 * 3 * 128 + 128 + 256 * 512 + 512 + 129

        private val HANN = FloatArray(WINDOW) { (0.5 - 0.5 * cos(2 * PI * it / WINDOW)).toFloat() }
        private val COS = FloatArray(WINDOW / 2) { cos(2 * PI * it / WINDOW).toFloat() }
        private val SIN = FloatArray(WINDOW / 2) { sin(2 * PI * it / WINDOW).toFloat() }
        /** Each place with its 8 bits the other way round */
        private val TURNED = IntArray(WINDOW) { place -> (0 until 8).sumOf { bit -> (place shr bit and 1) shl (7 - bit) } }

        /** (the low byte first, whatever this device does) */
        private fun floats(halves: ByteArray) =
            FloatArray(halves.size / 2) { half((halves[2 * it].toInt() and 0xff) or (halves[2 * it + 1].toInt() and 0xff shl 8)) }

        /** (Android's own Half is for 8 and later) */
        internal fun half(bits: Int): Float {
            val exponent = bits ushr 10 and 0x1f
            val part = bits and 0x3ff
            val size = if (exponent == 0) part / 16_777_216f else Float.fromBits(exponent + 112 shl 23 or (part shl 13))
            return if (bits and 0x8000 != 0) -size else size
        }
    }
}
