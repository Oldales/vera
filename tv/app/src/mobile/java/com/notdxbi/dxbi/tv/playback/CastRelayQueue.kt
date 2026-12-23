package com.notdxbi.dxbi.tv.playback

import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/**
 * Whose turn it is among the parts a TV asked the phone for: they come from one reader, one part at a time
 * (CastRelaySpec.lean, `Asks`). A TV that asks for the next part while it still gets the one before waits for it, and
 * so does one that asks again for a part it waited for. Any other ask ends those before it: the TV went elsewhere.
 */
class CastRelayQueue {
    class Ask(val part: Int)

    private val lock = ReentrantLock()
    private val moved = lock.newCondition()
    private val line = ArrayDeque<Ask>()
    private var closed = false

    /** [ended]: the part being sent is no longer wanted. It's called before this one can have its turn. */
    fun ask(part: Int, ended: () -> Unit = {}): Ask = lock.withLock {
        val ask = Ask(part)
        if (closed) return ask
        val sending = line.firstOrNull()
        val same = line.indexOfFirst { it.part == part }
        if (same >= 0) line[same] = ask
        else {
            if (line.lastOrNull()?.part != part - 1) line.clear()
            line += ask
        }
        if (sending != null && line.first() !== sending) ended()
        moved.signalAll()
        ask
    }

    /** Waits for the parts before it; false once it's no longer wanted */
    fun turn(ask: Ask): Boolean = lock.withLock {
        while (ask in line && line.first() !== ask) moved.await()
        ask in line
    }

    fun wants(ask: Ask): Boolean = lock.withLock { ask in line }

    /** Sent, or given up by the TV */
    fun done(ask: Ask) = lock.withLock {
        if (line.remove(ask)) moved.signalAll()
    }

    fun close() = lock.withLock {
        closed = true
        line.clear()
        moved.signalAll()
    }
}
