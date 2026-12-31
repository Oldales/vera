package java.util

import standin.locked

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
    fun nextDouble(): Double = ((next(26).toLong() shl 27) + next(27)) / (1L shl 53).toDouble()
    fun nextBoolean(): Boolean = next(1) != 0

    private companion object { const val MASK = (1L shl 48) - 1 }
}

/** Each has the lock of itself: a test goes through one in `synchronized(it) { … }` */
object Collections {
    fun <T> synchronizedList(list: MutableList<T>): MutableList<T> = SynchronizedList(list)
    fun <T> synchronizedSet(set: MutableSet<T>): MutableSet<T> = SynchronizedSet(set)

    private class SynchronizedList<T>(private val list: MutableList<T>) : AbstractMutableList<T>() {
        override val size get() = locked(this) { list.size }
        override fun get(index: Int): T = locked(this) { list[index] }
        override fun set(index: Int, element: T): T = locked(this) { list.set(index, element) }
        override fun add(element: T): Boolean = locked(this) { list.add(element) }
        override fun add(index: Int, element: T) = locked(this) { list.add(index, element) }
        override fun remove(element: T): Boolean = locked(this) { list.remove(element) }
        override fun removeAt(index: Int): T = locked(this) { list.removeAt(index) }
        override fun clear() = locked(this) { list.clear() }
        override fun iterator(): MutableIterator<T> = locked(this) { list.toMutableList().iterator() }
    }

    private class SynchronizedSet<T>(private val set: MutableSet<T>) : AbstractMutableSet<T>() {
        override val size get() = locked(this) { set.size }
        override fun contains(element: T): Boolean = locked(this) { element in set }
        override fun add(element: T): Boolean = locked(this) { set.add(element) }
        override fun remove(element: T): Boolean = locked(this) { set.remove(element) }
        override fun clear() = locked(this) { set.clear() }
        override fun iterator(): MutableIterator<T> = locked(this) { set.toMutableSet().iterator() }
    }
}
