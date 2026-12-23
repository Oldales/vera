package com.notdxbi.dxbi.tv.playback

import java.io.IOException
import java.util.PriorityQueue

/** The video being cast, read from its link a little at a time */
interface CastRelayInput {
    /** Begins again at the keyframe a part begins with */
    fun seek(cutUs: Long)

    /** Reads on a little, giving what it finds to [to]; false at the video's end */
    fun read(to: CastRelaySamples): Boolean

    /** How many bytes of picture can come before the sound that goes with the first of them */
    val soundBehind: Int
}

interface CastRelaySamples {
    fun picture(timeUs: Long, key: Boolean, bytes: ByteArray)
    fun sound(timeUs: Long, bytes: ByteArray)
}

interface CastDecoder {
    fun put(timeUs: Long, bytes: ByteArray)
    fun take(): CastPcm?
    /** No more is coming: [take] then gives all there is */
    fun finish()
    fun reset()
}

/** Stereo sound in, a frame of [CastRelayPlan.FRAME_SAMPLES] at a time, and as many AAC frames out */
interface CastEncoder {
    /** How many samples later than it went in a sound comes out */
    val delay: Int
    fun put(frame: ShortArray)
    fun take(waitMs: Long): ByteArray?
    fun release()
}

/**
 * The parts of a video a cast device asks for (`CastRelaySpec.lean`): the picture as the file has it, its sound decoded
 * and made AAC. It carries on from one part to the next, and begins again at a part when another one is asked for or the
 * one before was cut off. A part comes in pieces of about a second, so a big one never has to fit in memory.
 */
class CastRelayStream(
    private val plan: CastRelayPlan,
    private val input: CastRelayInput,
    private val decoder: CastDecoder,
    private val newEncoder: () -> CastEncoder,
    private val rate: Int,
    /** How much later everything is shown, for pictures decoded before the ones shown before them */
    private val laterUs: Long,
    private val nals: Boolean,
) : CastRelaySamples {
    private class Shown(val part: Int, val timeUs: Long, val key: Boolean, val bytes: ByteArray) { var decodedUs = 0L }

    private var next = 0
    private var whole = false
    private var part = 0
    private var number = 0

    // the picture: read, then given a decoding time once no picture shown earlier can still come
    private val waiting = ArrayDeque<Shown>()
    private val shownNext = PriorityQueue<Long>()
    private val ready = ArrayDeque<Shown>()
    private var decodedLast = 0L
    private var readPart = NONE
    private var readTo = 0L
    private var readPast = 0 // (bytes of picture from after the part)
    private var ended = false
    private var usual = 3_750 // (1/24 s, until two pictures are seen)

    // the sound: decoded, put on the grid, made AAC
    private var encoder: CastEncoder? = null
    private var grid = CastSoundGrid(rate, 0) {}
    private var stereo: CastStereo? = null
    private var stereoOf = 0 to 0
    private val frames = ArrayDeque<ByteArray>()
    private var frameFirst = 0L // (the number of the first in [frames])
    private var frameNext = 0L // (the number of the next out of the encoder)

    /** Gets ready to give part [n], from the first [piece] of it */
    fun begin(n: Int) {
        if (!whole || next != n) beginAgain(n)
        whole = false
        part = n
        readPast = (ready + waiting).sumOf { if (it.part > n) it.bytes.size else 0 }
    }

    private fun beginAgain(n: Int) {
        whole = false
        waiting.clear(); shownNext.clear(); ready.clear(); frames.clear()
        decodedLast = 0L
        readPart = NONE
        readTo = 0L
        ended = false
        part = n
        decoder.reset()
        stereo = null
        encoder?.release()
        encoder = null
        val made = newEncoder().also { encoder = it }
        // (a frame ahead of the first one sent: each AAC frame is half made from the one before)
        val first = plan.firstFrame(rate, n)
        val size = CastRelayPlan.FRAME_SAMPLES
        grid = CastSoundGrid(rate, (first - 1) * size + made.delay % size) { made.put(it) }
        frameNext = first - 1 - made.delay / size
        frameFirst = first
        input.seek(if (n == 0) 0 else plan.cuts[n]) // (what comes before the first keyframe is part of the first)
    }

    fun release() {
        whole = false
        encoder?.release()
        encoder = null
    }

    override fun picture(timeUs: Long, key: Boolean, bytes: ByteArray) {
        if (key) {
            val of = plan.partOfKeyframe(timeUs)
            if (of > readPart && (readPart != NONE || of >= part)) {
                while (waiting.isNotEmpty()) decodeNext()
                readPart = of
            }
        }
        if (readPart == NONE) return // (from before the part's first keyframe: nothing to decode it with)
        waiting += Shown(readPart, timeUs, key, if (nals) CastFmp4.withLengths(bytes) else bytes)
        if (readPart > part) readPast += bytes.size
        shownNext += timeUs
        readTo = maxOf(readTo, timeUs)
        if (waiting.size > OUT_OF_ORDER) decodeNext()
    }

    private fun decodeNext() {
        val shown = waiting.removeFirst()
        val smallest = shownNext.remove()
        var latest = shown.timeUs
        for (w in waiting) latest = minOf(latest, w.timeUs)
        shown.decodedUs = maxOf(decodedLast, minOf(smallest, latest + laterUs))
        decodedLast = shown.decodedUs
        ready += shown
    }

    override fun sound(timeUs: Long, bytes: ByteArray) {
        decoder.put(timeUs, bytes)
        hear()
    }

    private fun hear() {
        while (true) {
            val pcm = decoder.take() ?: return
            if (pcm.channels <= 0 || pcm.rate <= 0 || pcm.samples.isEmpty()) continue
            val kind = pcm.rate to pcm.channels
            val mix = stereo?.takeIf { stereoOf == kind } ?: CastStereo(pcm.rate, pcm.channels, rate).also { stereo = it; stereoOf = kind }
            grid.put(pcm.timeUs, mix.mix(pcm.samples))
        }
    }

    /** Takes the frames that are done, waiting up to [waitMs] for the first */
    private fun collect(waitMs: Long): Boolean {
        val from = encoder ?: throw IOException("closed")
        var wait = waitMs
        var any = false
        while (true) {
            val frame = from.take(wait) ?: return any
            any = true
            wait = 0
            if (frameNext++ >= frameFirst) frames += frame
        }
    }

    /** The next piece of the part, or null once all of it has been given */
    fun piece(): ByteArray? {
        if (whole) return null
        val lastFrame = plan.firstFrame(rate, part + 1)
        var idle = 0
        while (true) {
            collect(0)
            val read = ended || readPart > part // (all the part's pictures were read)
            val heard = frameNext >= lastFrame
            if (enough()) return give(lastFrame)
            if (read && heard) {
                if (ready.firstOrNull()?.part == part || (frames.isNotEmpty() && frameFirst < lastFrame)) return give(lastFrame)
                next = part + 1
                whole = true
                return null
            }
            if (read) {
                if (collect(3)) continue
                // sound is stored near its picture: past this, there is none here
                if (ended || readTo > plan.cuts[part + 1] + SOUND_LATE_US && readPast >= input.soundBehind) {
                    if (++idle > 400) throw IOException("the sound encoder gave nothing")
                    grid.silence(maxOf(grid.next + CastRelayPlan.FRAME_SAMPLES, lastFrame * CastRelayPlan.FRAME_SAMPLES))
                    continue
                }
            }
            if (!input.read(this)) {
                while (waiting.isNotEmpty()) decodeNext()
                ended = true
                decoder.finish()
            }
            hear()
        }
    }

    /** Whether there's a piece's worth of the part's picture, and a picture after it to end it at */
    private fun enough(): Boolean {
        val first = ready.firstOrNull()?.takeIf { it.part == part } ?: return false
        val last = ready.last()
        if (last.decodedUs - first.decodedUs < PIECE_US && ready.size < 8) return false
        var bytes = 0
        for (s in ready) {
            if (s.part != part) return false
            if (s.decodedUs - first.decodedUs >= PIECE_US || bytes >= PIECE_BYTES) return true
            bytes += s.bytes.size
        }
        return false
    }

    private fun give(lastFrame: Long): ByteArray {
        val pictures = ArrayList<CastFmp4.Sample>()
        var pictureAt = 0L
        var startUs = 0L
        var bytes = 0
        while (true) {
            val s = ready.firstOrNull()?.takeIf { it.part == part } ?: break
            if (pictures.isEmpty()) { pictureAt = CastFmp4.ticks(s.decodedUs); startUs = s.decodedUs }
            else if (s.decodedUs - startUs >= PIECE_US || bytes >= PIECE_BYTES) break
            ready.removeFirst()
            val at = CastFmp4.ticks(s.decodedUs)
            ready.firstOrNull()?.let { usual = (CastFmp4.ticks(it.decodedUs) - at).toInt() }
            pictures += CastFmp4.Sample(s.bytes, usual, (CastFmp4.ticks(s.timeUs + laterUs) - at).toInt(), s.key)
            bytes += s.bytes.size
        }
        val sound = ArrayList<CastFmp4.Sample>()
        val soundAt = frameFirst * CastRelayPlan.FRAME_SAMPLES + laterUs * rate / 1_000_000
        while (frameFirst < lastFrame) {
            val frame = frames.removeFirstOrNull() ?: break
            frameFirst++
            sound += CastFmp4.Sample(frame, CastRelayPlan.FRAME_SAMPLES)
        }
        return CastFmp4.fragment(++number, pictureAt, pictures, soundAt, sound)
    }

    private companion object {
        const val NONE = -1
        /** The most pictures H.264 and H.265 let come before one that is shown earlier */
        const val OUT_OF_ORDER = 16
        const val PIECE_US = 1_000_000L
        const val PIECE_BYTES = 1_500_000
        const val SOUND_LATE_US = 2_000_000L
    }
}
