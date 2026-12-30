package com.notdxbi.dxbi.tv.playback

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.roundToLong
import kotlin.math.sin

/** Decoded sound: [channels] samples for each moment, one moment after the other */
class CastPcm(val timeUs: Long, val rate: Int, val channels: Int, val samples: ShortArray)

/**
 * Vera: the sound of a video, as how much speech there is at each moment. It's cut in pieces of [PIECE_S] seconds of the
 * video, each [LOOKS] levels from 0 (nobody speaks) to 7. A piece the sound jumped into isn't told.
 */
class SyncEar(private val speech: SyncSpeech, private val piece: (number: Int, levels: ByteArray) -> Unit) {
    private var mix: Mono? = null
    /** The video's time where the sound without a gap began, and how many samples of it were heard since */
    private var began = 0.0
    private var heard = 0L
    /** What the next sound is expected to begin at */
    private var next = Double.NaN
    private val chunk = FloatArray(SyncSpeech.CHUNK)
    private var fill = 0

    private val halves = FloatArray(LOOKS * 2)
    private var filled = 0
    private var number = NONE

    fun put(sound: CastPcm) {
        if (sound.channels < 1 || sound.rate < 8000) return
        val at = sound.timeUs / 1e6
        val same = mix?.takeIf { it.rate == sound.rate && it.channels == sound.channels }
        if (same == null || abs(at - next) > GAP_S) {
            jump()
            mix = Mono(sound.rate, sound.channels)
            began = at
            next = at
        }
        next += sound.samples.size / sound.channels / sound.rate.toDouble()
        mix!!.mix(sound.samples) { v ->
            chunk[fill++] = v
            if (fill == chunk.size) {
                fill = 0
                told(speech.hear(chunk))
            }
        }
    }

    /** What comes next is from another place */
    fun jump() {
        mix = null
        fill = 0
        heard = 0
        next = Double.NaN
        filled = 0
        number = NONE
        speech.reset()
    }

    private fun told(chance: Float) {
        val from = began + heard * CHUNK_S
        heard++
        // (50 times a second, each from the chunk it's in)
        var half = kotlin.math.ceil((from - 1e-9) * 2 * PER_S).toLong()
        while (half / (2.0 * PER_S) < from + CHUNK_S - 1e-9) {
            if (half >= 0) look(half, chance)
            half++
        }
    }

    private fun look(half: Long, chance: Float) {
        val to = (half / halves.size).toInt()
        if (to != number) {
            number = to
            filled = 0
            halves.fill(0f)
        }
        halves[(half % halves.size).toInt()] = chance
        filled++
        // (the last look of the piece: mostly all of them were there)
        if (half % halves.size != halves.size - 1L || filled < halves.size * 4 / 5) return
        piece(number, ByteArray(LOOKS) { level((halves[it * 2] + halves[it * 2 + 1]) / 2) })
    }

    /** All sound in one ear, at 16 kHz unless [to] says otherwise: every speaker as FFmpeg does it, and nothing that would come back as noise */
    internal class Mono(val rate: Int, val channels: Int, to: Int = SyncSpeech.RATE) {
        private val gains = gains(channels)
        private val up: Int
        private val down: Int
        private val reach: Int
        private val taps: Array<FloatArray>
        private var held: FloatArray
        /** Where the next sample is taken, in [up]ths of a sample from the start of [held] */
        private var at: Long

        init {
            val common = common(rate, to)
            up = to / common
            down = rate / common
            val wide = maxOf(1.0, rate / to.toDouble())
            reach = (CROSSINGS * wide).toInt() + 1
            taps = Array(up) { phase ->
                val made = FloatArray(2 * reach) { i ->
                    val x = (i - reach + 1 - phase / up.toDouble()) / wide
                    if (abs(x) >= CROSSINGS) 0f
                    else ((if (abs(x) < 1e-9) 1.0 else sin(PI * x * CUT) / (PI * x * CUT)) * (0.5 + 0.5 * cos(PI * x / CROSSINGS))).toFloat()
                }
                val sum = made.sum()
                FloatArray(made.size) { made[it] / sum }
            }
            // (as if it was silent before)
            held = FloatArray(reach - 1)
            at = (reach - 1L) * up
        }

        inline fun mix(samples: ShortArray, use: (Float) -> Unit) {
            val moments = samples.size / channels
            val had = held.size
            val all = held.copyOf(had + moments)
            for (m in 0 until moments) {
                var v = 0f
                for (c in 0 until channels) v += samples[m * channels + c] * gains[c]
                all[had + m] = v / 32768f
            }
            while (at / up + reach < all.size) {
                val from = (at / up).toInt() - reach + 1
                val by = taps[(at % up).toInt()]
                var sum = 0f
                for (i in by.indices) sum += all[from + i] * by[i]
                use(sum)
                at += down
            }
            val gone = ((at / up).toInt() - reach + 1).coerceIn(0, all.size)
            held = all.copyOfRange(gone, all.size)
            at -= gone.toLong() * up
        }

        private companion object {
            const val CROSSINGS = 10
            const val CUT = 0.94

            fun common(a: Int, b: Int): Int = if (b == 0) a else common(b, a % b)

            /** FFmpeg's order: left, right, centre, bass, then the surrounds. No bass, and all together no louder than one. */
            fun gains(channels: Int): FloatArray {
                val each = when (channels) {
                    1 -> floatArrayOf(1f)
                    2 -> floatArrayOf(1f, 1f)
                    3 -> floatArrayOf(SIDE, SIDE, 1f)
                    4 -> floatArrayOf(SIDE, SIDE, 1f, BEHIND)
                    5 -> floatArrayOf(SIDE, SIDE, 1f, BEHIND, BEHIND)
                    else -> FloatArray(channels) { if (it < 2) SIDE else if (it == 2) 1f else if (it == 3) 0f else BEHIND }
                }
                val sum = each.sum()
                return FloatArray(channels) { each[it] / sum }
            }

            const val SIDE = 0.7071f
            const val BEHIND = 0.5f
        }
    }

    companion object {
        const val PIECE_S = 5
        /** Looks a second */
        const val PER_S = 25
        const val LOOKS = PIECE_S * PER_S
        const val LEVELS = 8
        private const val CHUNK_S = SyncSpeech.CHUNK / SyncSpeech.RATE.toDouble()
        private const val GAP_S = 0.05
        private const val NONE = -1
        private val STEPS = floatArrayOf(0.02f, 0.05f, 0.12f, 0.3f, 0.6f, 0.85f, 0.96f)

        fun level(chance: Float): Byte = STEPS.count { chance >= it }.toByte()
    }
}
