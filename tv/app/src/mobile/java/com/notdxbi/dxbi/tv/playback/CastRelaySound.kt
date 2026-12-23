package com.notdxbi.dxbi.tv.playback

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.roundToLong
import kotlin.math.sin

/** Decoded sound: [channels] samples for each moment, one moment after the other */
class CastPcm(val timeUs: Long, val rate: Int, val channels: Int, val samples: ShortArray)

/**
 * Surround sound as stereo, at [out] samples a second. Dialogue comes from the centre speaker, so it goes to both sides;
 * what adds up to too much is rounded off softly instead of cut.
 */
class CastStereo(private val rate: Int, private val channels: Int, private val out: Int) {
    /** Every [keep]th sample is kept (96 and 192 kHz sound as 48 kHz); 0 when that wouldn't give [out] */
    private val keep = if (rate % out == 0 && rate / out in 1..4) rate / out else 0
    private val filter = if (keep <= 1) FloatArray(0) else lowPass(keep)
    private val left = FloatArray(channels)
    private val right = FloatArray(channels)

    /** The end of what came before, for what comes next to follow on from */
    private var past = FloatArray(when (keep) { 1 -> 0; 0 -> 2; else -> (TAPS - 1) * 2 })
    /** Where the next sample is taken from, after what came before */
    private var at = 0.0
    private var skip = 0

    init {
        // FFmpeg's order: left, right, centre, bass, then the surrounds in pairs (5.1, 7.1)
        fun both(c: Int, gain: Float) { left[c] = gain; right[c] = gain }
        fun pairs(from: Int) { for (c in from until channels) if ((c - from) % 2 == 0) left[c] = SURROUND else right[c] = SURROUND }
        when (channels) {
            1 -> both(0, 1f)
            2 -> { left[0] = 1f; right[1] = 1f }
            else -> {
                left[0] = FRONT
                right[1] = FRONT
                both(2, CENTRE)
                when (channels) {
                    3 -> Unit
                    4 -> both(3, SURROUND) // (one speaker behind)
                    5 -> pairs(3) // (no bass)
                    7 -> { both(4, SURROUND); pairs(5) }
                    else -> pairs(4)
                }
            }
        }
    }

    /** Stereo samples, left and right in turn */
    fun mix(samples: ShortArray): ShortArray {
        val moments = samples.size / channels
        val mixed = FloatArray(past.size + moments * 2)
        past.copyInto(mixed)
        for (m in 0 until moments) {
            var l = 0f
            var r = 0f
            for (c in 0 until channels) {
                val v = samples[m * channels + c].toFloat()
                l += v * left[c]
                r += v * right[c]
            }
            mixed[past.size + m * 2] = l
            mixed[past.size + m * 2 + 1] = r
        }
        val made = when (keep) {
            1 -> ShortArray(mixed.size) { soften(mixed[it]) }
            0 -> between(mixed, moments)
            else -> every(mixed, moments)
        }
        if (past.isNotEmpty()) mixed.copyInto(past, 0, mixed.size - past.size, mixed.size)
        return made
    }

    private fun every(mixed: FloatArray, moments: Int): ShortArray {
        val count = ((moments - skip + keep - 1) / keep).coerceAtLeast(0)
        val made = ShortArray(count * 2)
        for (o in 0 until count) for (side in 0..1) {
            var sum = 0f
            var i = (skip + o * keep) * 2 + side
            for (tap in filter) { sum += mixed[i] * tap; i += 2 }
            made[o * 2 + side] = soften(sum)
        }
        skip += count * keep - moments
        return made
    }

    /** A rate that isn't a whole number of times [out] (only when a file is wrong about its sound) */
    private fun between(mixed: FloatArray, moments: Int): ShortArray {
        val step = rate.toDouble() / out
        val made = ArrayList<Short>((moments / step).toInt() * 2 + 4)
        while (at < moments) {
            val i = at.toInt()
            val part = (at - i).toFloat()
            for (side in 0..1) made += soften(mixed[i * 2 + side] * (1 - part) + mixed[i * 2 + 2 + side] * part)
            at += step
        }
        at -= moments
        return made.toShortArray()
    }

    private fun soften(v: Float): Short {
        val size = abs(v)
        if (size <= KNEE) return v.roundToInt().toShort()
        val over = (size - KNEE) / (LOUDEST - KNEE)
        val soft = KNEE + (LOUDEST - KNEE) * (over / (1 + over))
        return (if (v < 0) -soft else soft).roundToInt().toShort()
    }

    private companion object {
        const val FRONT = 0.8f
        const val CENTRE = 0.57f
        const val SURROUND = 0.4f
        const val KNEE = 26_000f
        const val LOUDEST = 32_767f
        const val TAPS = 63

        /** What can't be heard at the lower rate would come back as noise, so it's taken out first */
        fun lowPass(keep: Int): FloatArray {
            val made = FloatArray(TAPS) { i ->
                val x = i - (TAPS - 1) / 2.0
                val cut = 0.45 / keep
                val wave = if (x == 0.0) 2 * cut else sin(2 * PI * cut * x) / (PI * x)
                (wave * (0.54 - 0.46 * cos(2 * PI * i / (TAPS - 1)))).toFloat()
            }
            val sum = made.sum()
            return FloatArray(TAPS) { made[it] / sum }
        }
    }
}

/**
 * Sound put where its time says, in frames of [CastRelayPlan.FRAME_SAMPLES]: missing sound is silence, and sound from
 * before the start is dropped. [next] is the sample the next one goes to, counted from the video's beginning.
 */
class CastSoundGrid(private val rate: Int, start: Long, private val frame: (ShortArray) -> Unit) {
    var next = start
        private set
    private val held = ShortArray(CastRelayPlan.FRAME_SAMPLES * 2)
    private var fill = 0
    private var began = false

    fun put(timeUs: Long, stereo: ShortArray) {
        val at = (timeUs * rate / 1e6).roundToLong()
        val count = stereo.size / 2
        var from = 0
        // (a container's times are rounded: sound that follows on is left alone)
        if (!began || abs(at - next) > rate / JUMP) {
            if (at > next) silence(at) else from = minOf(next - at, count.toLong()).toInt()
        }
        began = began || from < count
        for (i in from until count) add(stereo[i * 2], stereo[i * 2 + 1])
    }

    /** Silence up to sample [to] */
    fun silence(to: Long) { while (next < to) add(0, 0) }

    private fun add(l: Short, r: Short) {
        held[fill++] = l
        held[fill++] = r
        next++
        if (fill == held.size) { fill = 0; frame(held) }
    }

    private companion object { const val JUMP = 20 } // (a twentieth of a second)
}
