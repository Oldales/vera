package com.notdxbi.dxbi.tv.playback

/**
 * Sequential single-range reader for small MKVs (total bitrate <= 5 Mb/s) on hosts that refuse
 * multi-range requests. Reuses [BorrowMkv.Walk] to emit audio samples strictly in file order from
 * at most one open [BorrowStream] at a time.
 *
 * - Pauses (closes the open socket cleanly) at [BorrowRules.SEQ_CAP_MS] ahead and resumes below
 *   [BorrowRules.SEQ_RESUME_MS], or sooner when the film's buffer runs low ([BorrowRules.seqNextPaused]).
 * - Preserves the active [BorrowMkv.Walk] (including its cluster timestamp) across pause/resume so
 *   no frame is dropped, duplicated, or mistimed.
 * - Cancels any open stream before starting the next seek.
 */
internal class BorrowSeqReader(
    private val source: BorrowBytes,
    private val track: BorrowMkv.Track,
    private val starts: LongArray,
    private val timesUs: LongArray,
    private val scale: Long,
    private val fileSize: Long,
) : BorrowReader {
    private var walk: BorrowMkv.Walk? = null
    private var stream: BorrowStream? = null
    private var held = ByteArray(0)
    private var heldAt = 0L
    private var paused = false
    private var ended_ = false
    private var count = 0L
    private var size = 0L

    override val ended: Boolean get() = ended_

    override fun seek(timeUs: Long) {
        rest()
        var to = timesUs.binarySearch(timeUs - BEFORE_US).let { if (it >= 0) it else -it - 2 }.coerceAtLeast(0)
        while (to > 0 && starts[to] == starts[to - 1]) to--
        val startAt = starts[to]
        walk = BorrowMkv.Walk(to, startAt, fileSize, track, scale)
        held = ByteArray(0)
        heldAt = startAt
        paused = false
        ended_ = false
    }

    override fun rest() {
        val open = stream
        stream = null
        held = ByteArray(0)
        heldAt = walk?.at ?: 0L
        open?.close()
    }

    override fun read(aheadMs: Long): List<BorrowSample>? = read(aheadMs, Long.MAX_VALUE)

    override fun read(aheadMs: Long, filmBufMs: Long): List<BorrowSample>? {
        val w = walk ?: return null
        if (ended_ || w.done) {
            ended_ = true
            rest()
            return emptyList()
        }
        paused = BorrowRules.seqNextPaused(paused, aheadMs, filmBufMs)
        if (paused) {
            rest()
            return null
        }

        // Handle skips past the current buffered chunk (e.g. large video frames or trailing metadata).
        var active = stream
        if (active == null) {
            active = source.stream(w.at).also { stream = it }
            held = ByteArray(0)
            heldAt = w.at
        } else if (w.at > active.at) {
            val skip = w.at - active.at
            if (skip > SKIP_REOPEN_BYTES) {
                rest()
                active = source.stream(w.at).also { stream = it }
                held = ByteArray(0)
                heldAt = w.at
            } else {
                while (w.at > active.at) {
                    val b = active.read()
                    if (b.isEmpty()) {
                        ended_ = true
                        rest()
                        return emptyList()
                    }
                    if (active.at > w.at) {
                        val keepFrom = (b.size - (active.at - w.at)).toInt().coerceIn(0, b.size)
                        held = if (keepFrom == 0) b else b.copyOfRange(keepFrom, b.size)
                        heldAt = w.at
                    }
                }
            }
        }

        val chunk = try {
            active.read()
        } catch (e: BorrowStopped) {
            rest()
            throw e
        } catch (e: BorrowRefused) {
            rest()
            throw e
        } catch (e: RuntimeException) {
            rest()
            throw e
        }

        if (chunk.isEmpty()) {
            // Drain any remaining buffered bytes once before marking EOF.
            val out = if (held.isNotEmpty()) {
                val drained = feedAndDrain(w, held)
                drained
            } else emptyList()
            ended_ = true
            rest()
            return out
        }

        held = if (held.isEmpty()) {
            heldAt = w.at
            chunk
        } else {
            val merged = ByteArray(held.size + chunk.size)
            held.copyInto(merged, 0)
            chunk.copyInto(merged, held.size)
            merged
        }

        val out = feedAndDrain(w, held)
        // Trim consumed bytes from `held` (or drop it if Walk jumped past the end).
        val endOfHeld = heldAt + held.size
        when {
            w.at >= endOfHeld -> {
                held = ByteArray(0)
                heldAt = w.at
            }
            w.at > heldAt -> {
                val used = (w.at - heldAt).toInt()
                held = held.copyOfRange(used, held.size)
                heldAt = w.at
            }
        }

        if (w.done) {
            ended_ = true
            rest()
        }
        return out
    }

    private fun feedAndDrain(w: BorrowMkv.Walk, data: ByteArray): List<BorrowSample> {
        val look = look()
        try {
            w.feed(data, look)
        } catch (e: BorrowRefused) {
            rest()
            throw e
        } catch (e: RuntimeException) {
            rest()
            throw e
        }
        if (w.out.isEmpty()) return emptyList()
        val out = ArrayList<BorrowSample>(w.out.size)
        out.addAll(w.out)
        w.out.clear()
        for (s in out) {
            count++
            size += s.data.size
        }
        return out
    }

    private fun look(): Int {
        val each = if (count == 0L) 0 else (size / count).toInt()
        return if (each in 1..SHORT) each + HEAD else HEAD
    }

    companion object {
        private const val BEFORE_US = 700_000L
        private const val HEAD = 48
        private const val SHORT = 4096
        private const val SKIP_REOPEN_BYTES = 1L shl 20
    }
}
