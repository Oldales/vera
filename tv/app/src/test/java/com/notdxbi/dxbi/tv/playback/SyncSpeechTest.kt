package com.notdxbi.dxbi.tv.playback

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.sin

/** The speech detector says what the one it was made from says (tools/speech-weights.py), whatever form the sound comes in */
class SyncSpeechTest {
    private fun speech() = SyncSpeech(File(System.getProperty("vera.speechFile") ?: "src/mobile/assets/speech.bin").readBytes())

    /** A voice-like buzz that comes and goes, over a little noise */
    private val buzz: FloatArray = run {
        var noise = 12345
        FloatArray(SyncSpeech.CHUNK * 40) { i ->
            val t = i / 16000.0
            noise = (noise * 1103515245 + 12345) and 0x7fffffff
            var voice = 0.0
            for (k in 1..15) {
                val loud = if (k in 4..6 || k in 9..10) 3.0 else 1.0
                voice += sin(2 * PI * 130 * k * t + (20 / 3.0) * k * (1 - cos(2 * PI * 3 * t))) / k * loud
            }
            (0.08 * max(0.0, sin(2 * PI * 2.5 * t)) * voice + (noise / 0x7fffffff.toDouble() - 0.5) * 0.01).toFloat()
        }
    }

    /** What the original makes of it (Silero VAD v6 in ONNX Runtime) */
    private val original = floatArrayOf(
        0.6679f, 0.7661f, 0.8576f, 0.8071f, 0.8489f, 0.9387f, 0.8940f, 0.4569f, 0.2616f, 0.1686f, 0.0970f, 0.0850f, 0.2042f, 0.7819f,
        0.8556f, 0.8503f, 0.8059f, 0.9015f, 0.9081f, 0.7569f, 0.3817f, 0.2353f, 0.1631f, 0.1133f, 0.0816f, 0.5970f, 0.8653f, 0.8942f,
        0.8041f, 0.8213f, 0.8316f, 0.7271f, 0.3759f, 0.1943f, 0.1143f, 0.0782f, 0.0595f, 0.1099f, 0.7182f, 0.7369f,
    )

    @Test
    fun itHearsWhatTheOriginalHears() {
        val speech = speech()
        repeat(2) { // (and the same again after a reset)
            speech.reset()
            val heard = FloatArray(40) { chunk -> speech.hear(buzz.copyOfRange(chunk * SyncSpeech.CHUNK, (chunk + 1) * SyncSpeech.CHUNK)) }
            assertArrayEquals(original, heard, 0.03f)
        }
    }

    /** Twelve seconds: the buzz for [from, to), else nothing; [rate] and [channels] as a file could have it */
    private fun pieces(rate: Int, channels: Int, fromS: Double, startUs: Long = 0, hole: LongRange = LongRange.EMPTY, talks: (Double) -> Boolean): Map<Int, ByteArray> {
        val out = HashMap<Int, ByteArray>()
        val ear = SyncEar(speech()) { number, levels -> out[number] = levels }
        val step = 1024
        for (block in 0 until (12 * rate / step)) {
            val at = block.toLong() * step
            val samples = ShortArray(step * channels)
            for (i in 0 until step) {
                val t = (at + i) / rate.toDouble() + fromS
                val place = (t * 16000) % (buzz.size - 1)
                val v = if (talks(t)) buzz[place.toInt()] * (1 - place % 1) + buzz[place.toInt() + 1] * (place % 1) else 0.0
                // (surround: the voice comes from the middle)
                for (c in 0 until channels) if (channels < 3 || c == 2) samples[i * channels + c] = (v * 32767).toInt().coerceIn(-32768, 32767).toShort()
            }
            val timeUs = startUs + at * 1_000_000 / rate
            if (timeUs !in hole) ear.put(CastPcm(timeUs, rate, channels, samples))
        }
        return out
    }

    @Test
    fun speechIsWhereItWasSaidAtAnyRateAndWithAnyNumberOfSpeakers() {
        for ((rate, channels) in listOf(16000 to 1, 48000 to 2, 44100 to 6, 24000 to 1)) {
            val told = pieces(rate, channels, 0.0) { it in 2.0..4.0 || it in 6.0..8.0 }
            assertEquals("$rate/$channels", setOf(0, 1), told.keys)
            fun loud(from: Double, to: Double) = (0 until 250).filter { it / 25.0 in from..to }.map { told.getValue(it / 125)[it % 125] }.average()
            // (the buzz itself stops now and then)
            assertTrue("$rate/$channels", loud(2.1, 4.0) > 2.5 && loud(6.1, 8.0) > 2.5)
            assertTrue("$rate/$channels", loud(0.2, 1.9) < 0.5 && loud(4.7, 5.9) < 0.5 && loud(8.7, 9.9) < 0.5)
        }
    }

    @Test
    fun aPieceWithAHoleOrThatWasJumpedIntoIsntTold() {
        assertEquals(setOf(1), pieces(48000, 2, 0.0, startUs = 3_000_000) { true }.keys.filter { it < 2 }.toSet())
        assertEquals(setOf(1), pieces(48000, 2, 0.0, hole = 1_000_000L..3_000_000L) { true }.keys)
    }
}
