package com.notdxbi.dxbi.tv.playback

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor.AudioFormat
import androidx.media3.common.audio.AudioProcessor.StreamMetadata
import androidx.media3.common.audio.BaseAudioProcessor
import androidx.media3.common.util.UnstableApi
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Moves the borrowed sound while it plays, to the sample: silence is put in to have it later, sound is left out to have it
 * earlier. The player's clock counts what comes out of here, so the picture goes on as if nothing had happened
 * (`BorrowSyncSpec.lean`, section 2). Turning to another standby slot instead would stop the picture for a moment each time:
 * Media3 says it's buffering until the new decoder has given its first sound. On the player's own thread.
 */
@OptIn(UnstableApi::class)
class BorrowShift : BaseAudioProcessor() {
    /** The borrowed sound the player reads; null: the video's own, which is never touched. Only [BorrowSource] says so: turning to it
     *  from the video's own resets the line of sound after this was set, so [onReset] leaves it alone. */
    var track: BorrowTrack? = null

    private var of: BorrowTrack? = null
    private var turn = 0
    /** How many frames later than the player was told, so far */
    private var done = 0L
    private var loud = false
    private var rises = false

    override fun onConfigure(input: AudioFormat): AudioFormat {
        if (input.encoding != C.ENCODING_PCM_16BIT) return AudioFormat.NOT_SET
        return input
    }

    override fun queueInput(input: ByteBuffer) {
        if (!input.hasRemaining()) return
        val track = track
        if (track !== of || track != null && track.turn != turn) {
            // (it began to read anew, and what was moved so far is in the times it's told)
            of = track
            turn = track?.turn ?: 0
            done = 0
            loud = false
            rises = false
        }
        val frame = inputAudioFormat.bytesPerFrame
        val rate = inputAudioFormat.sampleRate
        val here = input.remaining() / frame
        val goal = if (track == null) 0 else track.moved(done * C.MICROS_PER_SECOND / rate) * rate / C.MICROS_PER_SECOND
        // (a frame either way is what counting in microseconds makes of it)
        val more = (goal - done).let { if (it in -1..1) 0 else it }
        val fade = rate * FADE_MS / 1000
        when {
            here == 0 -> input.position(input.limit())
            more == 0L -> {
                copy(input, input.remaining(), if (rises) minOf(fade, here) else 0) { i, n -> i / n.toFloat() }
                rises = false
                loud = true
            }
            // (cut off at once it would click)
            loud -> {
                val n = minOf(fade, here)
                copy(input, n * frame, n) { i, of -> 1 - i / of.toFloat() }
                loud = false
            }
            more > 0 -> {
                val n = minOf(more, rate / 10L).toInt()
                val out = replaceOutputBuffer(n * frame)
                repeat(n * frame) { out.put(0) }
                out.flip()
                done += n
                rises = true
            }
            else -> {
                val n = minOf(-more, here.toLong()).toInt()
                input.position(input.position() + n * frame)
                done -= n
                rises = true
            }
        }
    }

    /** The next [bytes], the first [fade] frames of them as loud as [gain] says */
    private inline fun copy(input: ByteBuffer, bytes: Int, fade: Int, gain: (Int, Int) -> Float) {
        val out = replaceOutputBuffer(bytes)
        val end = input.position() + bytes
        val samples = input.order(ByteOrder.nativeOrder())
        for (i in 0 until fade) repeat(inputAudioFormat.channelCount) { out.putShort((samples.short * gain(i, fade)).toInt().toShort()) }
        val limit = input.limit()
        input.limit(end)
        out.put(input)
        input.limit(limit)
        out.flip()
    }

    /** The clock begins again at the times it's told, so what was moved so far no longer counts (`anew` in the spec) */
    override fun onFlush(streamMetadata: StreamMetadata) = anew()

    private fun anew() {
        done = 0
        loud = false
        rises = false
    }

    override fun onReset() {
        of = null
        anew()
    }

    private companion object { const val FADE_MS = 5 }
}
