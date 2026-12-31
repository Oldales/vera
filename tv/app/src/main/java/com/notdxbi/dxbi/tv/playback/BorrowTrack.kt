package com.notdxbi.dxbi.tv.playback

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.TrackGroup
import androidx.media3.common.util.UnstableApi
import androidx.media3.decoder.DecoderInputBuffer
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.FormatHolder
import androidx.media3.exoplayer.source.SampleStream
import java.io.IOException

/** Sound as its file has it, from before a place to after another */
class BorrowWindow(val format: Format, val samples: List<BorrowSample>)

/** Writes down whether a borrowed sound is in time, and does nothing with it. Main thread. */
interface BorrowCheck {
    /** [first]: the id of the video's sound that played last. [laterMs]: what the viewer moved the borrowed one by. */
    fun tick(exo: ExoPlayer, track: BorrowTrack, first: String?, laterMs: Long, tickMs: Long)
    /** That sound doesn't play any more */
    fun over()
    fun close()
}

/**
 * The sound of another copy, loaded ahead on a thread of its own for the player to read ([Stream]). It loads while the player
 * plays it, or once [prime] was called. [lost]: it can't go on (called once, on its own thread). What's loaded by then still
 * plays, until [close].
 */
@OptIn(UnstableApi::class)
class BorrowTrack(
    private val reader: BorrowReader, format: Format, private val listener: VeraSoundListener?, private val link: BorrowLink?,
    private val maxBehindBytes: Long = DEFAULT_BEHIND_BYTES,
    /** Which files it's from, for the viewer's timing ([BorrowTiming.files]) */
    val files: String = "",
    val subtitles: BorrowSpokenText? = null,
    private val lost: (IOException) -> Unit,
) {
    val format: Format = format.buildUpon().setId(ID).setSelectionFlags(0).build()
    val group = TrackGroup(ID, this.format)

    private val lock = Object()
    private val samples = ArrayList<BorrowSample>()
    /** The next one the player reads */
    private var at = 0
    /** Accounted bytes in `samples[0 until at]` (aligned payload + [SAMPLE_OVERHEAD_BYTES] per sample) */
    private var behindBytes = 0L
    private val trimSlackBytes = minOf(TRIM_SLACK_BYTES, (maxBehindBytes / 4L).coerceAtLeast(0L))
    /** How much later than its file says the viewer wants it (below 0: earlier), and how much of that is in the times the player is
     *  told. The rest is [BorrowShift]'s to do (`BorrowSyncSpec.lean`, section 2). [samples] keep the file's own times. */
    private var wantUs = 0L
    private var usedUs = 0L
    /** How the file goes with the video ([BorrowFit]): [wantUs] is that where the video is, and the viewer's own on top */
    private var goes = BorrowMap.NONE
    private var ownUs = 0L
    /** What the subtitles were told last */
    private var toldUs = 0L
    /** Counts how often the player began to read anew */
    @Volatile var turn = 0
        private set
    /** How long the video is, when it's known: later sound doesn't go on after it */
    @Volatile var filmUs = Long.MAX_VALUE
    /** It was moved: [listener] hears it again, at its new times */
    private var retell = false
    /** The next one [listener] hears */
    private var heard = 0
    /** Where the player is going: sound well before it isn't kept */
    private var from = 0L
    /** Where the video is, as far as it was told ([follow]) */
    private var place = 0L
    /** How much video the player has buffered ahead, in milliseconds */
    private var filmBufMs = Long.MAX_VALUE
    private var jump: Long? = null
    private var subSeekEpoch = 0L
    private var wanted = false
    private var resetReader = false
    private var playingFromUs = Long.MAX_VALUE
    private var firstReadUs = Long.MAX_VALUE
    /** Where in the video it was last asked to begin, without the viewer's part: [map]'s times */
    @Volatile var askedUs = 0L
        private set
    private var begun = false
    private var ended = false
    private var closed = false
    private var stopped = false
    /** Since when every request failed; 0: the last one didn't */
    private var failingSince = 0L
    /** It jumped or ran out: the player gets no more until there's a bit again, or it would start and stop */
    private var dry = true

    private val thread = Thread(::load, "vera-borrowed-sound").apply { isDaemon = true; priority = Thread.NORM_PRIORITY - 1 }

    fun start() = thread.start()

    fun close() {
        synchronized(lock) { closed = true; samples.clear(); at = 0; behindBytes = 0L }
        subtitles?.close()
        stop()
    }

    /** No more is loaded. What's there still plays. */
    fun stop() {
        synchronized(lock) { stopped = true; lock.notifyAll() }
        link?.close()
    }

    /** It was closed, or can't go on */
    val over: Boolean get() = synchronized(lock) { stopped }

    /** For how long its host hasn't been reached, in milliseconds */
    val unreachableMs: Long get() = synchronized(lock) { if (failingSince == 0L) 0 else (System.nanoTime() - failingSince) / 1_000_000 }

    val isClosed: Boolean get() = synchronized(lock) { closed }

    /** Loads from here on, before the player asks for it */
    fun prime(timeUs: Long) = prime(timeUs, Long.MAX_VALUE)

    fun prime(timeUs: Long, filmBufMs: Long) {
        synchronized(lock) { this.filmBufMs = filmBufMs }
        go(timeUs)
    }

    /** The player has advanced through sound read from this selection. */
    fun playedAt(timeUs: Long): Boolean = synchronized(lock) {
        !closed && timeUs > maxOf(playingFromUs, firstReadUs)
    }

    /** All of it: `later` in the proof */
    val laterUs: Long get() = synchronized(lock) { wantUs }
    /** What the menu shows and saves of that */
    val viewerUs: Long get() = synchronized(lock) { ownUs }
    val map: BorrowMap get() = synchronized(lock) { goes }

    /** The viewer wants it this much later than it was found to fit. Nothing is asked for again: what's loaded stays. */
    fun move(viewerUs: Long) = put { ownUs = viewerUs }

    /** Comparing it said that it has to be heard this much later than its file says. The viewer's own stays. [prime] brings it to its place. */
    fun fit(laterUs: Long) = fit(BorrowMap.shift(laterUs))

    /** The same, in pieces or at another speed. Only what mixes ([BorrowMix]) can play that. */
    fun fit(map: BorrowMap) = put { goes = map }

    private fun put(what: () -> Unit) {
        val now = synchronized(lock) {
            val before = goes
            what()
            wantUs = ownUs + goes.laterAt(place - ownUs)
            if (wantUs != toldUs || goes !== before) retell = true
            toldUs = wantUs
            wantUs
        }
        subtitles?.shift(now)
    }

    /** The place in the file that's heard when the video is at [timeUs] */
    private fun inFile(timeUs: Long) = goes.toFile(timeUs - ownUs)
    /** When this one is heard; null: never */
    private fun heardUs(s: BorrowSample): Long? = goes.toVideo(s.timeUs)?.plus(ownUs)

    /**
     * How much later than the player was told it should sound, with [doneUs] of that done already. Earlier leaves out sound: until
     * there's enough to do that and play on, it stays as it is.
     */
    fun moved(doneUs: Long): Long = synchronized(lock) {
        val goal = wantUs - usedUs
        val left = samples.getOrNull(at)?.let { samples.last().timeUs - it.timeUs } ?: 0
        if (goal >= doneUs || ended || left - (doneUs - goal) >= START_US) goal else doneUs
    }

    /** The sound from [fromUs] to [toUs] of the video, without what the viewer moved it by, if all of that is loaded now */
    fun window(fromUs: Long, toUs: Long): BorrowWindow? = synchronized(lock) {
        val from = goes.toFile(fromUs)
        val to = goes.toFile(toUs)
        val by = fromUs - from
        val first = samples.indexOfLast { it.timeUs <= from }
        if (closed || jump != null || first < 0 || samples.last().timeUs < to || !goes.whole(fromUs, toUs)) null
        else { // (looked for from there on: a file's times aren't always in order, `window_has_an_end`)
            var last = first
            while (samples[last].timeUs < to) last++
            BorrowWindow(format, samples.subList(first, last + 1).let { all -> if (by == 0L) all.toList() else all.map { BorrowSample(it.timeUs + by, it.data) } })
        }
    }

    /** The player plays another track for now */
    fun rest() = synchronized(lock) {
        wanted = false
        failingSince = 0
        firstReadUs = Long.MAX_VALUE
        resetRead()
    }

    /** The next one for a decoder beside the player ([BorrowMix]), which reads instead of [Stream]; null: not there yet, or it began
     *  anew since [of]. What ends before [fromUs] of the file is passed over. [going]: it still has sound to play, so it takes whatever
     *  there is, and a stall that ends in time isn't heard (`gets` in the proof). */
    fun take(of: Int, fromUs: Long, going: Boolean = false): BorrowSample? = synchronized(lock) {
        if (of != turn || !serves() && !(going && jump == null)) return null
        while (at < samples.size - 1 && samples[at + 1].timeUs <= fromUs) {
            behindBytes += sampleBytes(samples[at].data.size)
            at++
        }
        val s = samples.getOrNull(at)?.takeIf { !past(it) } ?: return null
        firstReadUs = minOf(firstReadUs, s.timeUs + usedUs)
        behindBytes += sampleBytes(s.data.size)
        at++
        trimBehindLocked()
        s
    }

    /** All of it was taken */
    fun finished(of: Int): Boolean = synchronized(lock) {
        of == turn && jump == null && (ended && at >= samples.size || samples.getOrNull(at)?.let(::past) == true)
    }

    /** What was taken has to be read once more, from where the video is */
    fun again() = synchronized(lock) { go(place) } // (in one step: a jump in between would be undone)

    /** Called under [lock], before the loader can start another request. */
    private fun resetRead() {
        resetReader = true
        link?.hurry()
        lock.notifyAll()
    }

    /**
     * The video is here now. While the sound is only being loaded nobody reads it, so this alone says how much of it is still
     * ahead. It changes nothing else: [prime] would stop what's being asked for.
     */
    fun follow(timeUs: Long) = follow(timeUs, Long.MAX_VALUE)

    fun follow(timeUs: Long, filmBufMs: Long) {
        val now = synchronized(lock) {
            place = timeUs
            this.filmBufMs = filmBufMs
            if (goes.simple) return
            // (over a cut, or a little further every minute)
            wantUs = ownUs + goes.laterAt(timeUs - ownUs)
            if (kotlin.math.abs(wantUs - toldUs) < TELL_US) return
            toldUs = wantUs
            wantUs
        }
        subtitles?.shift(now)
    }

    /** The player reads from here on */
    fun go(timeUs: Long) = go(timeUs, seeking = false)

    /** The video jumped. Stop the open response even if the sought samples are already loaded. */
    fun seek(timeUs: Long) = go(timeUs, seeking = true)

    private fun go(timeUs: Long, seeking: Boolean) {
        synchronized(lock) {
            if (closed) return
            wanted = true
            turn++
            place = timeUs
            playingFromUs = timeUs
            firstReadUs = Long.MAX_VALUE
            // (before its own beginning it starts there, and [BorrowShift] puts the silence in front)
            val inFile = inFile(timeUs).coerceAtLeast(0)
            wantUs = timeUs - inFile(timeUs)
            usedUs = timeUs - inFile
            askedUs = (timeUs - ownUs).coerceAtLeast(0)
            // (it's on its way there)
            if (!seeking && samples.isEmpty() && !ended && kotlin.math.abs(inFile - from) < NEAR_US && (jump != null || begun)) {
                lock.notifyAll()
                return
            }
            val here = samples.indexOfLast { it.timeUs <= inFile }
            // (what's loaded still reaches it. Behind the first there's sound that was dropped)
            if (jump == null && here >= 0 && (here < samples.size - 1 || ended || inFile - samples[here].timeUs < NEAR_US)) {
                adjustBehindLocked(here)
                at = here
                if (seeking) resetRead() else lock.notifyAll()
                return
            }
            samples.clear()
            at = 0
            behindBytes = 0L
            heard = 0
            ended = false
            dry = true
            from = inFile
            jump = inFile
            begun = true
            subSeekEpoch = subtitles?.beginSeek() ?: 0L
            resetRead()
        }
    }

    /** Sound without a gap after [timeUs] of the video, in microseconds; everything there is counts as a day */
    fun aheadUs(timeUs: Long): Long = synchronized(lock) {
        val inFile = inFile(timeUs).coerceAtLeast(0)
        if (jump != null) 0 else if (ended) C.MICROS_PER_SECOND * 86_400 else ((samples.lastOrNull()?.timeUs ?: inFile) - inFile).coerceAtLeast(0)
    }

    /** The same from where the video was last ([follow]) */
    val aheadUs: Long get() = synchronized(lock) { aheadUs(place) }

    /** The player waits for sound that isn't there yet */
    val starving: Boolean get() = synchronized(lock) { wanted && !serves() }

    private fun serves(): Boolean {
        if (jump != null) return false
        if (samples.getOrNull(at)?.let(::past) == true) return true
        if (ended) dry = false
        else if (at >= samples.size) dry = true
        else if (samples.last().timeUs - samples[at].timeUs >= START_US) dry = false
        return !dry
    }

    /** It would only be heard after the video's end */
    private fun past(s: BorrowSample) = wantUs > 0 && heardUs(s).let { it != null && it >= filmUs }

    private fun load() {
        try {
            while (!over) step()
        } catch (e: BorrowRefused) {
            fail(e)
        } catch (e: RuntimeException) { // (a file nobody has tried before: its sound is one that can't be had)
            fail(IOException(e))
        } catch (e: OutOfMemoryError) { // (the film has its own sound to go on with)
            fail(IOException(e))
        } finally {
            reader.rest()
        }
    }

    private fun step() {
        val reset: Boolean
        val reading: Boolean
        val ahead: Long
        val filmBuf: Long
        val to: Long?
        val epoch: Long
        synchronized(lock) {
            while (!stopped && !wanted && !resetReader) lock.wait()
            if (stopped) return
            reset = resetReader
            resetReader = false
            reading = wanted
            to = if (reading) jump else null
            epoch = subSeekEpoch
            if (reading) {
                jump = null
                link?.again()
            }
            ahead = ahead()
            filmBuf = filmBufMs
        }
        if (reset) reader.rest()
        if (!reading) return
        try {
            to?.let {
                reader.seek(it)
                listener?.jumped()
                subtitles?.seekReady(epoch)
            }
            val more = reader.read(ahead / 1000, filmBuf)
            synchronized(lock) {
                if (stopped || jump != null) return
                if (more != null) { failingSince = 0; take(more) }
                tell()
                ended = reader.ended
                if (ended) subtitles?.markEnded(epoch)
                if (!resetReader && (more == null || ended)) lock.wait(REST_MS)
            }
        } catch (e: BorrowStopped) {
            // (whoever stopped it said where to go on)
        } catch (e: BorrowRefused) {
            throw e
        } catch (e: IOException) { // (the connection: whoever waits for the sound decides when it takes too long)
            synchronized(lock) {
                if (failingSince == 0L) failingSince = System.nanoTime()
                if (!stopped && !resetReader) lock.wait(AGAIN_MS)
            }
        }
    }

    /** Sound the player still has in front of it: `ahead` in the proof */
    private fun ahead(): Long {
        val last = samples.lastOrNull() ?: return 0
        return (last.timeUs - maxOf(inFile(place), samples[minOf(at, samples.size - 1)].timeUs)).coerceAtLeast(0)
    }

    private fun fail(e: IOException) {
        val told = synchronized(lock) { stopped }
        stop()
        if (!told) lost(e)
    }

    private fun take(more: List<BorrowSample>) {
        for (s in more) if (s.timeUs >= from - NEAR_US) samples += s
        trimBehindLocked()
    }

    private fun adjustBehindLocked(newAt: Int) {
        if (newAt == at) return
        if (newAt > at) {
            for (i in at until newAt) behindBytes += sampleBytes(samples[i].data.size)
        } else {
            for (i in newAt until at) behindBytes -= sampleBytes(samples[i].data.size)
            if (behindBytes < 0L) behindBytes = 0L
        }
    }

    private fun trimBehindLocked() {
        if (behindBytes <= maxBehindBytes + trimSlackBytes) return
        var gone = 0
        var freed = 0L
        while (gone < at && behindBytes - freed > maxBehindBytes) {
            freed += sampleBytes(samples[gone].data.size)
            gone++
        }
        if (gone > 0) {
            samples.subList(0, gone).clear()
            at -= gone
            heard = (heard - gone).coerceAtLeast(0)
            behindBytes = (behindBytes - freed).coerceAtLeast(0L)
        }
    }

    internal fun behindBytesForTest(): Long = synchronized(lock) { behindBytes }

    /** What the subtitles are synced by: also what came before the player took this track */
    private fun tell() {
        if (listener?.wants(ID) != true) return
        if (retell) {
            retell = false
            heard = at
            listener.jumped()
        }
        val to = minOf(samples.size, heard + TELL)
        for (i in heard until to) samples[i].let { listener.sound(ID, format, heardUs(it) ?: return@let, it.data) }
        heard = to
    }

    /** What the player reads it from */
    inner class Stream : SampleStream {
        private var told = false

        override fun isReady(): Boolean = synchronized(lock) { serves() }

        /** Its loss is dealt with by [lost]: the video goes on */
        override fun maybeThrowError() {}

        override fun readData(holder: FormatHolder, buffer: DecoderInputBuffer, flags: Int): Int {
            if (!told || flags and SampleStream.FLAG_REQUIRE_FORMAT != 0) {
                holder.format = format
                told = true
                return C.RESULT_FORMAT_READ
            }
            synchronized(lock) {
                if (!serves()) return C.RESULT_NOTHING_READ
                val s = samples.getOrNull(at)
                if (s == null || past(s)) {
                    buffer.setFlags(C.BUFFER_FLAG_END_OF_STREAM)
                    return C.RESULT_BUFFER_READ
                }
                buffer.setFlags(C.BUFFER_FLAG_KEY_FRAME)
                buffer.timeUs = s.timeUs + usedUs
                if (flags and SampleStream.FLAG_OMIT_SAMPLE_DATA == 0) {
                    buffer.ensureSpaceForWrite(s.data.size)
                    buffer.data!!.put(s.data)
                }
                // (`VeraShapedStream` looks at a sample first and then goes past it without its data)
                if (flags and SampleStream.FLAG_OMIT_SAMPLE_DATA == 0) firstReadUs = minOf(firstReadUs, s.timeUs + usedUs)
                if (flags and SampleStream.FLAG_PEEK == 0) {
                    behindBytes += sampleBytes(s.data.size)
                    at++
                    trimBehindLocked()
                }
                return C.RESULT_BUFFER_READ
            }
        }

        override fun skipData(positionUs: Long): Int = synchronized(lock) {
            var n = 0
            while (at < samples.size - 1 && samples[at + 1].timeUs + usedUs <= positionUs) {
                behindBytes += sampleBytes(samples[at].data.size)
                at++
                n++
            }
            if (n > 0) trimBehindLocked()
            n
        }
    }

    companion object {
        /** The track's id in the player's lists */
        const val ID = VeraStandbySlots.BORROWED_AUDIO_ID
        /** What's kept behind the player, on phone and TV (12 MiB, 3 MiB with little memory), counting real heap overhead. */
        const val DEFAULT_BEHIND_BYTES = 12L shl 20
        const val LOW_RAM_BEHIND_BYTES = 3L shl 20
        /** Conservative per-sample overhead on 64-bit ART (BorrowSample + ByteArray header + ArrayList slot). */
        const val SAMPLE_OVERHEAD_BYTES = 64L
        const val TRIM_SLACK_BYTES = 256L * 1024L

        fun sampleBytes(dataSize: Int): Long =
            ((dataSize.coerceAtLeast(0).toLong() + 7L) and 7L.inv()) + SAMPLE_OVERHEAD_BYTES

        /** [lowRam]: on a TV `tvWeak`. [heap]: the most memory the app may take. With little of it the video's buffer is the small one too (`VeraPlayback`). */
        fun behindBudgetBytes(lowRam: Boolean, heap: Long = Runtime.getRuntime().maxMemory()): Long =
            if (lowRam || heap < 384L shl 20) LOW_RAM_BEHIND_BYTES else DEFAULT_BEHIND_BYTES

        private const val NEAR_US = 150_000L
        private const val REST_MS = 500L
        private const val AGAIN_MS = 2000L
        internal const val START_US = 2_000_000L
        private const val TELL = 2000
        /** The copy's subtitles are moved along when they'd be this far off */
        private const val TELL_US = 50_000L
    }
}
