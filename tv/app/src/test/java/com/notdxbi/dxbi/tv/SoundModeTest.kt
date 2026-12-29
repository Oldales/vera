package com.notdxbi.dxbi.tv

import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor.AudioFormat
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Dialogue boost and Night mode while the sound changes under them, as it does with sound from another copy */
class SoundModeTest {
    private fun sound(channels: Int, frames: Int = 480) = ByteBuffer.allocateDirect(frames * channels * 2).order(ByteOrder.nativeOrder())
        .apply { repeat(frames * channels) { putShort(((it / channels % 48 - 24) * 400).toShort()) }; flip() }

    /** Media3 tells a filter of the next sound while the last of the one before still goes through it, and flushes it in between */
    @Test fun whatIsLeftOfTheSoundBeforeStillGoesThrough() {
        for (mode in SoundMode.MODES) for ((before, after) in listOf(6 to 2, 2 to 6, 8 to 1, 1 to 8)) {
            val filter = SoundMode().apply { this.mode = mode }
            filter.configure(AudioFormat(48_000, before, C.ENCODING_PCM_16BIT))
            filter.flush()
            fun play(channels: Int) = sound(channels).let { val size = it.remaining(); filter.queueInput(it); assertEquals("${mode.label} $before to $after", size, filter.output.remaining()) }
            play(before)
            filter.configure(AudioFormat(44_100, after, C.ENCODING_PCM_16BIT))
            play(before)
            filter.flush()
            play(after)
        }
    }

    @Test fun theSoundAfterwardsIsAsIfItWereTheFirst() {
        fun heard(filter: SoundMode): List<Short> { filter.queueInput(sound(2)); return filter.output.let { b -> List(b.remaining() / 2) { b.short } } }
        val wide = AudioFormat(48_000, 6, C.ENCODING_PCM_16BIT)
        val narrow = AudioFormat(44_100, 2, C.ENCODING_PCM_16BIT)
        val fresh = SoundMode().apply { mode = SoundMode.MODES[1]; configure(narrow); flush() }
        val used = SoundMode().apply { mode = SoundMode.MODES[1]; configure(wide); flush(); queueInput(sound(6)); output; configure(narrow); queueInput(sound(6)); output; flush() }
        val (a, b) = heard(fresh) to heard(used)
        assertTrue("it does something", a.any { abs(it.toInt()) > 0 })
        assertEquals(a, b)
    }
}
