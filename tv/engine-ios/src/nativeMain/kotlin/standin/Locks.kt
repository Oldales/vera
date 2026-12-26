package standin

import kotlin.experimental.ExperimentalNativeApi
import kotlin.native.identityHashCode
import kotlinx.atomicfu.locks.ReentrantLock
import kotlinx.atomicfu.locks.reentrantLock
import kotlinx.atomicfu.locks.withLock

/**
 * `synchronized(x)`: one lock for each object, as on the JVM, which the same thread can take again.
 *
 * Kotlin/Native objects have no lock of their own, so there's a table of the objects somebody holds or waits for right now.
 * An entry goes when its last user leaves, so nothing is kept of an object nobody locks. The table itself is only held for a
 * moment, never while somebody's block runs or while waiting: two objects can't get in each other's way by sharing a place in
 * it. Mirrors `vera/proofs/EngineLockSpec.lean`.
 */
@PublishedApi
internal object Monitors {
    class Monitor(val of: Any) {
        val lock: ReentrantLock = reentrantLock()
        /** Who holds it or waits for it. Read and changed only with the shard's lock */
        var users = 0
        var next: Monitor? = null
    }

    private class Shard {
        val lock = reentrantLock()
        var first: Monitor? = null
    }

    private const val SHARDS = 64
    private val shards = Array(SHARDS) { Shard() }

    @OptIn(ExperimentalNativeApi::class)
    private fun shardOf(o: Any): Shard {
        val h = o.identityHashCode()
        return shards[(h xor (h ushr 16)) and (SHARDS - 1)]
    }

    fun enter(o: Any): Monitor {
        val shard = shardOf(o)
        val monitor = shard.lock.withLock {
            var m = shard.first
            while (m != null && m.of !== o) m = m.next
            (m ?: Monitor(o).also { it.next = shard.first; shard.first = it }).also { it.users++ }
        }
        monitor.lock.lock()
        return monitor
    }

    fun exit(monitor: Monitor) {
        monitor.lock.unlock()
        val shard = shardOf(monitor.of)
        shard.lock.withLock {
            if (--monitor.users == 0) {
                var before: Monitor? = null
                var m = shard.first
                while (m !== monitor) { before = m; m = m!!.next }
                if (before == null) shard.first = monitor.next else before.next = monitor.next
            }
        }
    }

    /** For the tests: how many objects are locked or waited for */
    fun size(): Int = shards.sumOf { s -> s.lock.withLock { generateSequence(s.first) { it.next }.count() } }
}

internal inline fun <R> locked(o: Any, block: () -> R): R {
    val monitor = Monitors.enter(o)
    try {
        return block()
    } finally {
        Monitors.exit(monitor)
    }
}
