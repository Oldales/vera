package com.notdxbi.dxbi.tv.playback

import java.io.IOException

/**
 * [BorrowBytes] that give way: while the film buffers or borrowed sound gets ready nothing is asked, and a request that's under way
 * is stopped and sent again afterwards. One reader's own thread reads; [busy], [tick] and [stop] come from another.
 *
 * [hurry] and [again] are the link's ([BorrowLink.hurry]): whoever reads stops with [BorrowStopped], until it may go on.
 */
class BorrowPatience(private val bytes: BorrowBytes, private val hurry: () -> Unit, private val again: () -> Unit, busy: Boolean) : BorrowBytes {
    private val lock = Object()
    private var busy = busy
    private var stopped = false
    private var over = false
    private var spentMs = 0L
    private var mostMs = Long.MAX_VALUE
    private var stops = 0

    override val size get() = bytes.size
    override val left get() = bytes.left
    override fun stream(at: Long): BorrowStream = throw UnsupportedOperationException("only pieces")

    fun busy(now: Boolean) = synchronized(lock) {
        if (busy != now) {
            busy = now
            if (now) hurry()
            lock.notifyAll()
        }
    }

    /** For good: nobody waits for it any more */
    fun stop() = synchronized(lock) { stopped = true; hurry(); lock.notifyAll() }

    /** What comes next may take this long. Time it had to give way doesn't count. */
    fun allow(ms: Long) = synchronized(lock) { spentMs = 0; mostMs = ms; over = false }

    fun tick(ms: Long) = synchronized(lock) {
        if (busy || over || stopped) return@synchronized
        spentMs += ms
        if (spentMs >= mostMs) { over = true; hurry() }
    }

    override fun read(pieces: List<BorrowPiece>): List<ByteArray> {
        while (true) {
            synchronized(lock) {
                while (busy && !stopped) lock.wait()
                check()
                again()
            }
            try {
                return bytes.read(pieces).also { synchronized(lock) { if (stopped) throw BorrowStopped() } }
            } catch (e: BorrowStopped) {
                synchronized(lock) { check() }
                // (a film that stops and starts all the time leaves no room for this)
                if (++stops > MOST_STOPS) throw BorrowRefused("stopped too often")
            }
        }
    }

    private fun check() {
        if (stopped) throw BorrowStopped()
        if (over) throw BorrowLate()
    }

    private companion object { const val MOST_STOPS = 20 }
}

/** It took longer than it may */
class BorrowLate : IOException("too slow")
