package com.notdxbi.dxbi.tv.playback

import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.decoder.ffmpeg.CastFfmpegDecoder
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.ForwardingAudioSink
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.roundToInt

/** Where a voice's sound comes from: [BorrowDonor], or a test's */
interface MixSource {
    /** The only part checked so far, in the video's time. Null after the whole copy passes. */
    val window: BorrowWindowMs? get() = null
    /** How much later the viewer wants it than it was found to fit, in microseconds */
    val laterUs: Long
    val ring: MixRing?
    /** Nothing more comes */
    val ended: Boolean
    /** It's known to have nothing somewhere in these frames */
    fun lacks(from: Long, to: Long): Boolean
    /** Loaded without a gap from where the video is, in milliseconds */
    val aheadMs: Long
    fun shape(shape: MixShape?)
    fun at(frame: Long, hurry: Boolean)
}

/**
 * The sum itself: the video's own samples go in and as many come out, faded over to the other copy's and back
 * (`BorrowMixSpec.lean`). [play] and [own] may come from any thread, the rest from the player's.
 */
class MixBlend {
    private class Voice(val source: MixSource, val later: Long) {
        var gain = 0
        /** It was heard: those before it go on fading out */
        var begun = false
        var samples = ShortArray(0)
        var there = 0
    }

    @Volatile private var wanted: MixSource? = null
    @Volatile private var on = false
    /** Whose sound went out alone in the last piece the output took */
    @Volatile private var loud: MixSource? = null
    /** The same for the piece it has yet to take */
    private var next: MixSource? = null
    /** A preview can be withdrawn while the output still has part of a buffer to take. */
    private var pendingPreview: MixSource? = null
    fun revoked(): Boolean = pendingPreview?.let { !on || wanted !== it } == true
    /** What goes to the speaker is the other copy's alone, and it's the one that is wanted */
    val full: Boolean get() = on && loud.let { it != null && it === wanted }

    private var shape: MixShape? = null
    private var target: Voice? = null
    private val others = ArrayList<Voice>(2)
    private var counted = UNKNOWN
    /** Nothing went through since the last jump */
    private var fresh = true
    /** The last wait after a jump was for nothing */
    private var spent = false
    private var own = ShortArray(0)

    /** The one that was heard in the last piece (`hear` in the proof) */
    private var up: Voice? = null
    /** It ran out: the video's own is heard until enough of it is loaded */
    @Volatile private var short = false
    /** Where in the video that happened, within the last minute of it */
    private val fell = ArrayDeque<Long>()
    @Volatile private var recent = 0
    @Volatile private var gaps = 0
    /** Whose these are: just after another one was picked they're still the last one's */
    @Volatile private var of: MixSource? = null
    val out: Boolean get() = short && of === wanted
    val falls: Int get() = if (of === wanted) recent else 0
    val holes: Int get() = if (of === wanted) gaps else 0

    /** Another place, or another copy: what was before says nothing about it */
    private fun anew() {
        up = null
        short = false
        fell.clear()
        recent = 0
    }

    /** Whether [target] is heard in this piece */
    private fun hears(target: Voice, first: Long, frames: Int): Boolean {
        val shape = shape!!
        val source = target.source
        val there = goal(target, first, frames)
        if (up === target && on && !there) {
            val at = first - target.later
            if (source.lacks(at, at + frames + shape.fade)) gaps++
            else if (!source.ended) {
                short = true
                fell += first
            }
        }
        while (fell.isNotEmpty() && first - fell.first() > shape.rate * BorrowMixRules.FALLS_MS / 1000) fell.removeFirst()
        recent = fell.size
        if (short && there && (source.ended || source.aheadMs >= BorrowMixRules.backMs(recent))) short = false
        return (there && !short).also { up = if (it) target else null }
    }

    fun play(source: MixSource) { wanted = source; on = true }
    fun own() { on = false; loud = null }
    fun forget(source: MixSource) { if (wanted === source) { on = false; loud = null; wanted = null } }

    fun shape(to: MixShape?) {
        if (to != shape) {
            shape = to
            target = null
            others.clear()
            counted = UNKNOWN
            loud = null
            next = null
            anew()
        }
        wanted?.shape(to)
    }

    fun flush() {
        counted = UNKNOWN
        fresh = true
        others.clear()
        target?.gain = 0
        next = null
        anew()
    }

    /** The output has the last piece now */
    fun taken() { loud = next }

    /** The output takes the next piece's time as it's told */
    fun torn() { counted = UNKNOWN }

    private fun first(us: Long): Long {
        val shape = shape!!
        val told = shape.frames(us)
        return if (counted == UNKNOWN) told else BorrowMixRules.place(shape.rate * BorrowMixRules.DRIFT_MS / 1000L, counted, told)
    }

    private fun goal(v: Voice, first: Long, frames: Int): Boolean =
        BorrowMixRules.goal(on, there(v, first), frames, shape!!.fade)

    private fun there(v: Voice, first: Long): Int = v.source.ring?.takeIf { it.shape == shape }?.there(first - v.later) ?: 0

    /** The one that is wanted now, told where the video is */
    private fun aim(first: Long, frames: Int) {
        val shape = shape!!
        val source = wanted
        if (source !== of) {
            anew()
            gaps = 0
            of = source
        }
        val was = target
        if (source == null) {
            if (was != null) { others += was; target = null }
        } else {
            source.shape(shape)
            val later = shape.frames(source.laterUs)
            if (was == null || was.source !== source || was.later != later) {
                if (was != null) others += was
                val back = others.firstOrNull { it.source === source && it.later == later }
                others -= listOfNotNull(back).toSet()
                target = back ?: Voice(source, later)
                target!!.begun = target!!.gain > 0
            }
            val at = first - later
            source.at(at, hurry = there(target!!, first) < frames + shape.fade)
        }
        // A withdrawn preview may not fade into the next selection.
        others.removeAll { it.gain == 0 || it.source.window != null }
    }

    /** Whether this piece is held back a moment longer: a jump, and the other copy isn't there yet */
    fun waits(us: Long, frames: Int, heldMs: Long): Boolean {
        if (shape == null || !fresh || !on) return false
        val first = first(us)
        aim(first, frames)
        val target = target ?: return false
        if (target.source.window != null) return false
        val at = first - target.later
        val nothing = target.source.ended || target.source.lacks(at, at + frames + shape!!.fade)
        val waits = BorrowMixRules.waits(on, goal(target, first, frames), fresh, spent || nothing, heldMs)
        if (!waits && heldMs >= BorrowMixRules.WAIT_MS) spent = true
        return waits
    }

    /** [input]'s samples to [out], from its first on */
    fun mix(input: ByteBuffer, us: Long, out: ByteBuffer) {
        pendingPreview = null
        val shape = shape ?: run { out.put(input); return }
        val n = shape.channels
        val frames = input.remaining() / (2 * n)
        val first = first(us)
        counted = first + frames
        aim(first, frames)
        val target = target
        // A seek or the end of the checked part must also silence an already loud voice.
        // Never treat that boundary as a stall, which would hold back a later promotion.
        var leftInWindow = Long.MAX_VALUE
        if (target != null) target.source.window?.let { window ->
            // Round both edges inward at rates such as 44.1 kHz.
            val start = (window.fromMs * shape.rate + 999) / 1000
            leftInWindow = window.framesLeft(first, frames, shape.rate, shape.fade)
            if (!on || wanted !== target.source || first < start || frames > leftInWindow) {
                target.gain = 0
                up = null
                fresh = false
                next = null
                out.put(input)
                return
            }
            pendingPreview = target.source
        }
        val up = target != null && hears(target, first, frames)
        val fade = shape.fade
        if (fresh) {
            fresh = false
            if (up) { target!!.gain = fade; target.begun = true }
        }
        if (others.isEmpty() && (target == null || target.gain == 0 && !up)) {
            next = null
            out.put(input)
            return
        }
        if (up) target!!.begun = true
        val sinks = target == null || BorrowMixRules.sinks(on, up, target.begun)
        val voices = if (target == null) others else others + target
        for (v in voices) {
            if (v.samples.size < frames * n) v.samples = ShortArray(frames * n)
            val ring = v.source.ring?.takeIf { it.shape == shape }
            val read = ring?.read(first - v.later, frames, v.samples) ?: 0
            // (what's there after this piece says how loud it can still be)
            v.there = if (read < frames) read else ring!!.there(first - v.later).coerceAtLeast(frames)
            if (v === target && leftInWindow < v.there) v.there = leftInWindow.toInt()
        }
        if (own.size < frames * n) own = ShortArray(frames * n)
        input.asShortBuffer().get(own, 0, frames * n)
        input.position(input.position() + frames * 2 * n)
        // (its thread can have begun anew since `up`: then it has less than that, or nothing)
        val alone = target != null && others.isEmpty() && up && target.gain == fade && target.there >= frames && leftInWindow >= frames + fade
        if (alone) {
            for (i in 0 until frames * n) out.putShort(target!!.samples[i])
        } else for (f in 0 until frames) {
            var rest = fade
            for (v in voices) {
                val left = v.there - f
                v.gain = when {
                    v === target -> BorrowMixRules.step(fade, v.gain, left, up)
                    sinks -> BorrowMixRules.step(fade, v.gain, left, false)
                    else -> minOf(v.gain, left)
                }.coerceAtLeast(0)
                rest -= v.gain
            }
            for (c in 0 until n) {
                val i = f * n + c
                var sum = own[i] * rest.coerceAtLeast(0)
                for (v in voices) if (v.gain > 0) sum += v.samples[i] * v.gain
                out.putShort((sum.toFloat() / fade).roundToInt().coerceIn(-32768, 32767).toShort())
            }
        }
        if (target?.gain == fade) spent = false
        next = if (target?.gain == fade) target.source else null
    }

    private companion object { const val UNKNOWN = Long.MIN_VALUE }
}

/**
 * The phone's [BorrowMix]: it stands between the player and its sound output ([sink]). The player's clock counts the samples that go
 * through, and those are as many as before, so the picture never notices.
 */
@OptIn(UnstableApi::class)
class BorrowMixer(
    private val decoder: (Format) -> MixDecoder = ::MixFfmpeg,
    /** On the main thread */
    private val tell: (() -> Unit) -> Unit = { Handler(Looper.getMainLooper()).post(it) },
) : BorrowMix {
    private val blend = MixBlend()
    private val donors = ArrayList<Donor>()
    @Volatile override var plain = false
        private set
    override val heard: Boolean get() = blend.full
    override val out: Boolean get() = blend.out
    override val falls: Int get() = blend.falls
    override val holes: Int get() = blend.holes
    override var onBroken: (BorrowTrack) -> Unit = {}

    private class Donor(val of: BorrowDonor) : MixSource {
        @Volatile override var window: BorrowWindowMs? = null
        override val laterUs: Long get() = of.track.viewerUs
        override val ring: MixRing? get() = of.ring
        override val ended: Boolean get() = of.ended || of.over
        override fun lacks(from: Long, to: Long) = of.lacks(from, to)
        override val aheadMs: Long get() = of.track.aheadUs / 1000
        override fun shape(shape: MixShape?) { if (of.shape != shape) of.shape = shape }
        override fun at(frame: Long, hurry: Boolean) = of.at(frame, hurry)
    }

    override fun plays(format: Format): Boolean = format.sampleMimeType in BorrowedAudio.FFMPEG_COMPILED && CastFfmpegDecoder.plays(format.sampleMimeType)

    override fun preview(track: BorrowTrack, window: BorrowWindowMs) = start(track, window)

    override fun play(track: BorrowTrack) = start(track, null)

    private fun start(track: BorrowTrack, window: BorrowWindowMs?) {
        val had = donors.firstOrNull { it.of.track === track && !it.of.over }
        // (the one before has what it needs to fade out)
        donors.removeAll { d -> (d !== had).also { if (it) d.of.close() } }
        val donor = had ?: Donor(BorrowDonor(track, { decoder(track.format) }) { tell { onBroken(track) } }).also {
            donors += it
            it.of.start()
        }
        donor.window = window
        blend.play(donor)
    }

    override fun own() = blend.own()

    override fun rest(track: BorrowTrack) {
        donors.removeAll { d -> (d.of.track === track).also { if (it) { d.of.close(); blend.forget(d) } } }
    }

    override fun close() {
        for (d in donors) { d.of.close(); blend.forget(d) }
        donors.clear()
    }

    fun sink(own: AudioSink): AudioSink = Sink(own)

    private inner class Sink(own: AudioSink) : ForwardingAudioSink(own) {
        private var offsetUs = 0L
        private var bytesPerFrame = 0
        private var mixed: ByteBuffer = ByteBuffer.allocateDirect(1 shl 15).order(ByteOrder.nativeOrder())
        /** The output hasn't taken all of [mixed] yet: it gets the same piece until it has */
        private var held = false
        private var playing = false
        /** Since when a piece is held back; 0: none is */
        private var waitsNs = 0L

        override fun setOutputStreamOffsetUs(outputStreamOffsetUs: Long) {
            offsetUs = outputStreamOffsetUs
            super.setOutputStreamOffsetUs(outputStreamOffsetUs)
        }

        override fun configure(inputFormat: Format, specifiedBufferSize: Int, outputChannels: IntArray?) {
            super.configure(inputFormat, specifiedBufferSize, outputChannels)
            val samples = inputFormat.sampleMimeType == MimeTypes.AUDIO_RAW && inputFormat.pcmEncoding == C.ENCODING_PCM_16BIT &&
                outputChannels == null && inputFormat.channelCount in 1..8 && inputFormat.sampleRate > 0
            bytesPerFrame = if (samples) 2 * inputFormat.channelCount else 0
            blend.shape(if (samples) MixShape(inputFormat.sampleRate, inputFormat.channelCount) else null)
            plain = samples
        }

        override fun handleBuffer(buffer: ByteBuffer, presentationTimeUs: Long, encodedAccessUnitCount: Int): Boolean {
            if (bytesPerFrame == 0) return super.handleBuffer(buffer, presentationTimeUs, encodedAccessUnitCount)
            if (!held) {
                val us = presentationTimeUs - offsetUs
                val size = buffer.remaining()
                val now = System.nanoTime()
                if (blend.waits(us, size / bytesPerFrame, if (waitsNs == 0L) 0 else (now - waitsNs) / 1_000_000)) {
                    // (paused nobody hears that it waits, so it doesn't count)
                    if (!playing) waitsNs = 0 else if (waitsNs == 0L) waitsNs = now
                    return false
                }
                waitsNs = 0
                if (mixed.capacity() < size) mixed = ByteBuffer.allocateDirect(size * 2).order(ByteOrder.nativeOrder())
                mixed.clear()
                blend.mix(buffer.duplicate().order(ByteOrder.nativeOrder()), us, mixed)
                mixed.flip()
                held = true
            }
            // Keep the same output buffer and position on retries, replacing only unconsumed bytes.
            if (blend.revoked()) {
                val own = buffer.duplicate()
                own.position(own.position() + mixed.position())
                mixed.duplicate().put(own)
            }
            if (!super.handleBuffer(mixed, presentationTimeUs, encodedAccessUnitCount)) return false
            held = false
            blend.taken()
            buffer.position(buffer.limit())
            return true
        }

        override fun handleDiscontinuity() {
            blend.torn()
            super.handleDiscontinuity()
        }

        override fun play() { playing = true; super.play() }
        override fun pause() { playing = false; super.pause() }

        private fun emptied() {
            held = false
            waitsNs = 0
            blend.flush()
        }

        override fun flush() { emptied(); super.flush() }
        override fun reset() { emptied(); super.reset() }
    }
}

/** The player's FFmpeg decoder, as casting uses it */
@OptIn(UnstableApi::class)
private class MixFfmpeg(format: Format) : MixDecoder {
    private val of = CastFfmpegDecoder(format)
    override fun put(timeUs: Long, bytes: ByteArray) = of.put(timeUs, bytes)
    override fun take(): CastPcm? = of.take()
    override fun finish() = of.finish()
    override fun reset() = of.reset()
    override fun release() = of.release()
}
