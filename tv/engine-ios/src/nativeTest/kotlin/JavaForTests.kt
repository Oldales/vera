package java.util

// The bits of Java only Android's tests use

/** Java's own numbers for a seed */
class Random(seed: Long) {
    private var s = (seed xor 0x5DEECE66DL) and MASK

    private fun next(bits: Int): Int {
        s = (s * 0x5DEECE66DL + 0xBL) and MASK
        return (s ushr (48 - bits)).toInt()
    }

    fun nextInt(bound: Int): Int {
        if (bound and -bound == bound) return ((bound.toLong() * next(31)) shr 31).toInt()
        while (true) {
            val bits = next(31)
            val value = bits % bound
            if (bits - value + (bound - 1) >= 0) return value
        }
    }

    fun nextInt(): Int = next(32)
    fun nextBoolean(): Boolean = next(1) != 0

    private companion object { const val MASK = (1L shl 48) - 1 }
}

object Collections {
    fun <T> synchronizedList(list: MutableList<T>): MutableList<T> = Synchronized(list)
    fun <T : Any> synchronizedSet(@Suppress("UNUSED_PARAMETER") empty: MutableSet<T>): MutableSet<T> = java.util.concurrent.ConcurrentHashMap.newKeySet()

    private class Synchronized<T>(private val list: MutableList<T>) : AbstractMutableList<T>() {
        private val lock = kotlinx.atomicfu.locks.reentrantLock()
        private inline fun <R> held(block: () -> R): R { lock.lock(); try { return block() } finally { lock.unlock() } }
        override val size get() = held { list.size }
        override fun get(index: Int): T = held { list[index] }
        override fun set(index: Int, element: T): T = held { list.set(index, element) }
        override fun add(element: T): Boolean = held { list.add(element) }
        override fun add(index: Int, element: T) = held { list.add(index, element) }
        override fun removeAt(index: Int): T = held { list.removeAt(index) }
        override fun iterator(): MutableIterator<T> = held { list.toMutableList().iterator() }
    }
}
