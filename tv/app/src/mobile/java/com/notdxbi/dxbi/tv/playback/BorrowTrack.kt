package com.notdxbi.dxbi.tv.playback

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.TrackGroup
import androidx.media3.common.util.UnstableApi
import androidx.media3.decoder.DecoderInputBuffer
import androidx.media3.exoplayer.FormatHolder
import androidx.media3.exoplayer.source.SampleStream
import java.io.IOException

/**
 * The sound of another copy, loaded ahead on a thread of its own for the player to read ([Stream]). It loads while the player
 * plays it, or once [prime] was called. [lost]: it can't go on (called once, on its own thread).
 */
@OptIn(UnstableApi::class)
class BorrowTrack(
    private val reader: BorrowReader, format: Format, private val listener: VeraSoundListener?, private val link: BorrowLink?,
    val subtitles: BorrowSubtitles? = null,
    private val lost: (IOException) -> Unit,
) {
    val format: Format = format.buildUpon().setId(ID).setSelectionFlags(0).build()
    val group = TrackGroup(ID, this.format)

    private val lock = Object()
    private val samples = ArrayList<BorrowSample>()
    /** The next one the player reads */
    private var at = 0
    /** The next one [listener] hears */
    private var heard = 0
    /** Where the player is going: sound well before it isn't kept */
    private var from = 0L
    private var jump: Long? = null
    private var subSeekEpoch = 0L
    private var wanted = false
    private var playingFromUs = Long.MAX_VALUE
    private var firstReadUs = Long.MAX_VALUE
    private var begun = false
    private var ended = false
    private var closed = false
    /** It jumped or ran out: the player gets no more until there's a bit again, or it would start and stop */
    private var dry = true

    private val thread = Thread(::load, "vera-borrowed-sound").apply { isDaemon = true; priority = Thread.NORM_PRIORITY - 1 }

    fun start() = thread.start()

    fun close() {
        synchronized(lock) { closed = true; samples.clear(); at = 0; lock.notifyAll() }
        subtitles?.close()
        link?.close()
    }

    /** It was closed, or can't go on */
    val over: Boolean get() = synchronized(lock) { closed }

    /** Loads from here on, before the player asks for it */
    fun prime(timeUs: Long) {
        synchronized(lock) { wanted = true }
        go(timeUs)
    }

    /** The player has advanced through sound read from this selection. */
    fun playedAt(timeUs: Long): Boolean = synchronized(lock) {
        !closed && timeUs > maxOf(playingFromUs, firstReadUs)
    }

    /** The player plays another track for now */
    fun rest() = synchronized(lock) {
        wanted = false
        firstReadUs = Long.MAX_VALUE
    }

    /** The player reads from here on */
    fun go(timeUs: Long) {
        synchronized(lock) {
            if (closed) return
            wanted = true
            playingFromUs = timeUs
            firstReadUs = Long.MAX_VALUE
            // (it's on its way there)
            if (samples.isEmpty() && !ended && kotlin.math.abs(timeUs - from) < NEAR_US && (jump != null || begun)) return
            val here = samples.indexOfLast { it.timeUs <= timeUs }
            // (what's loaded still reaches it. Behind the first there's sound that was dropped)
            if (jump == null && here >= 0 && (here < samples.size - 1 || ended || timeUs - samples[here].timeUs < NEAR_US)) {
                at = here
                lock.notifyAll()
                return
            }
            samples.clear()
            at = 0
            heard = 0
            ended = false
            dry = true
            from = timeUs
            jump = timeUs
            begun = true
            subSeekEpoch = subtitles?.beginSeek() ?: 0L
            link?.hurry()
            lock.notifyAll()
        }
    }

    /** Sound without a gap after [timeUs], in microseconds; everything there is counts as a day */
    fun aheadUs(timeUs: Long): Long = synchronized(lock) {
        if (jump != null) 0 else if (ended) C.MICROS_PER_SECOND * 86_400 else ((samples.lastOrNull()?.timeUs ?: timeUs) - timeUs).coerceAtLeast(0)
    }

    /** The player waits for sound that isn't there yet */
    val starving: Boolean get() = synchronized(lock) { wanted && !serves() }

    private fun serves(): Boolean {
        if (jump != null) return false
        if (ended) dry = false
        else if (at >= samples.size) dry = true
        else if (samples.last().timeUs - samples[at].timeUs >= START_US) dry = false
        return !dry
    }

    private fun load() {
        while (true) {
            var ahead = 0L
            var to: Long? = null
            var epoch = 0L
            synchronized(lock) {
                while (!closed && !wanted) lock.wait()
                if (closed) return
                to = jump
                jump = null
                epoch = subSeekEpoch
                if (to != null) link?.again()
                ahead = if (samples.isEmpty()) 0 else (samples.last().timeUs - samples[minOf(at, samples.size - 1)].timeUs) / 1000
            }
            try {
                to?.let {
                    reader.seek(it)
                    listener?.jumped()
                    subtitles?.seekReady(epoch)
                }
                val more = reader.read(ahead)
                synchronized(lock) {
                    if (closed) return
                    if (jump != null) return@synchronized
                    if (more != null) take(more)
                    tell()
                    ended = reader.ended
                    if (ended) subtitles?.markEnded(epoch)
                    if (more == null || ended) lock.wait(REST_MS)
                }
            } catch (e: BorrowStopped) {
                if (synchronized(lock) { closed }) return
            } catch (e: BorrowRefused) {
                fail(e)
                return
            } catch (e: IOException) { // (the connection: whoever waits for the sound decides when it takes too long)
                synchronized(lock) { if (!closed && jump == null) lock.wait(AGAIN_MS) }
            } catch (e: RuntimeException) { // (a file nobody has tried before: its sound is one that can't be had)
                fail(IOException(e))
                return
            }
        }
    }

    private fun fail(e: IOException) {
        close()
        lost(e)
    }

    private fun take(more: List<BorrowSample>) {
        for (s in more) if (s.timeUs >= from - NEAR_US) samples += s
        // (a little is kept behind, for a jump back of ten seconds)
        val old = samples.getOrNull(minOf(at, samples.size - 1))?.timeUs?.minus(BEHIND_US) ?: return
        val gone = samples.indexOfFirst { it.timeUs >= old }.coerceAtMost(at)
        if (gone > 500) { samples.subList(0, gone).clear(); at -= gone; heard = (heard - gone).coerceAtLeast(0) }
    }

    /** What the subtitles are synced by: also what came before the player took this track */
    private fun tell() {
        if (listener?.wants(ID) != true) return
        val to = minOf(samples.size, heard + TELL)
        for (i in heard until to) samples[i].let { listener.sound(ID, format, it.timeUs, it.data) }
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
                if (s == null) {
                    buffer.setFlags(C.BUFFER_FLAG_END_OF_STREAM)
                    return C.RESULT_BUFFER_READ
                }
                buffer.setFlags(C.BUFFER_FLAG_KEY_FRAME)
                buffer.timeUs = s.timeUs
                if (flags and SampleStream.FLAG_OMIT_SAMPLE_DATA == 0) {
                    buffer.ensureSpaceForWrite(s.data.size)
                    buffer.data!!.put(s.data)
                }
                if (flags and SampleStream.FLAG_PEEK == 0) {
                    if (flags and SampleStream.FLAG_OMIT_SAMPLE_DATA == 0) firstReadUs = minOf(firstReadUs, s.timeUs)
                    at++
                }
                return C.RESULT_BUFFER_READ
            }
        }

        override fun skipData(positionUs: Long): Int = synchronized(lock) {
            var n = 0
            while (at < samples.size - 1 && samples[at + 1].timeUs <= positionUs) { at++; n++ }
            n
        }
    }

    companion object {
        /** The track's id in the player's lists */
        const val ID = VeraStandbySlots.BORROWED_AUDIO_ID
        private const val NEAR_US = 150_000L
        private const val BEHIND_US = 20_000_000L
        private const val REST_MS = 500L
        private const val AGAIN_MS = 2000L
        internal const val START_US = 2_000_000L
        private const val TELL = 2000
    }
}
