package java.util.concurrent

import kotlinx.atomicfu.locks.reentrantLock
import kotlinx.atomicfu.locks.withLock

/** One lock for each map. `keys`, `values` and `entries` are copies: walking them never fails while another thread writes */
class ConcurrentHashMap<K : Any, V : Any>(size: Int = 16) : MutableMap<K, V> {
    constructor(from: Map<K, V>) : this(from.size) { putAll(from) }

    private val lock = reentrantLock()
    private val m = HashMap<K, V>(size)

    override val size: Int get() = lock.withLock { m.size }
    override fun isEmpty() = lock.withLock { m.isEmpty() }
    override fun containsKey(key: K) = lock.withLock { m.containsKey(key) }
    override fun containsValue(value: V) = lock.withLock { m.containsValue(value) }
    override fun get(key: K): V? = lock.withLock { m[key] }
    override fun put(key: K, value: V): V? = lock.withLock { m.put(key, value) }
    override fun remove(key: K): V? = lock.withLock { m.remove(key) }
    fun remove(key: K, value: V): Boolean = lock.withLock { if (m[key] == value) { m.remove(key); true } else false }
    override fun putAll(from: Map<out K, V>) = lock.withLock { m.putAll(from) }
    override fun clear() = lock.withLock { m.clear() }
    override val keys: MutableSet<K> get() = lock.withLock { KeyCopy(m.keys.toMutableSet()) { remove(it) != null } }
    override val values: MutableCollection<V> get() = lock.withLock { m.values.toMutableList() }
    override val entries: MutableSet<MutableMap.MutableEntry<K, V>> get() = lock.withLock { HashMap(m).entries }
    fun putIfAbsent(key: K, value: V): V? = lock.withLock { m[key] ?: run { m[key] = value; null } }
    fun computeIfAbsent(key: K, f: (K) -> V): V = lock.withLock { m[key] ?: f(key).also { m[key] = it } }
    fun compute(key: K, f: (K, V?) -> V?): V? = lock.withLock { f(key, m[key]).also { if (it == null) m.remove(key) else m[key] = it } }
    fun merge(key: K, value: V, f: (V, V) -> V?): V? = lock.withLock {
        val old = m[key]
        (if (old == null) value else f(old, value)).also { if (it == null) m.remove(key) else m[key] = it }
    }

    companion object {
        fun <T : Any> newKeySet(): MutableSet<T> = SafeSet()
    }
}

private class SafeSet<T : Any> : AbstractMutableSet<T>() {
    private val lock = reentrantLock()
    private val s = HashSet<T>()
    override val size get() = lock.withLock { s.size }
    override fun add(element: T) = lock.withLock { s.add(element) }
    override fun remove(element: T) = lock.withLock { s.remove(element) }
    override fun contains(element: T) = lock.withLock { s.contains(element) }
    override fun clear() = lock.withLock { s.clear() }
    override fun iterator() = lock.withLock { KeyCopy(s.toMutableSet()) { remove(it) } }.iterator()
}

/** A copy of some keys whose removals reach where they came from, by `remove`, `removeAll` or its iterator */
private class KeyCopy<K>(private val s: MutableSet<K>, private val drop: (K) -> Boolean) : AbstractMutableSet<K>() {
    override val size get() = s.size
    override fun contains(element: K) = element in s
    override fun add(element: K): Boolean = throw UnsupportedOperationException()
    override fun remove(element: K): Boolean { s.remove(element); return drop(element) }
    override fun iterator() = object : MutableIterator<K> {
        private val i = s.iterator()
        private var last: K? = null
        override fun hasNext() = i.hasNext()
        override fun next(): K = i.next().also { last = it }
        @Suppress("UNCHECKED_CAST")
        override fun remove() { i.remove(); drop(last as K) }
    }
}
