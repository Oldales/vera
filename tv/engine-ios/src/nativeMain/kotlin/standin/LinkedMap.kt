package standin

/** java.util.LinkedHashMap with what Kotlin's own lacks: the "drop the oldest" hook, and the order by last use */
open class LinkedMap<K, V>(size: Int = 16, @Suppress("UNUSED_PARAMETER") load: Float = 0.75f, private val byUse: Boolean = false) : AbstractMutableMap<K, V>() {
    constructor(from: Map<out K, V>) : this(from.size) { putAll(from) }

    private val m = kotlin.collections.LinkedHashMap<K, V>(size)

    protected open fun removeEldestEntry(eldest: MutableMap.MutableEntry<K, V>?): Boolean = false

    override fun put(key: K, value: V): V? {
        val isNew = !m.containsKey(key)
        val old = if (byUse && !isNew) m.remove(key) else m[key]
        m[key] = value
        if (isNew) {
            val first = m.entries.first()
            if (removeEldestEntry(first)) m.remove(first.key)
        }
        return old
    }

    override fun get(key: K): V? {
        if (!byUse || !m.containsKey(key)) return m[key]
        val v = m.remove(key)
        @Suppress("UNCHECKED_CAST")
        m[key] = v as V
        return v
    }

    override fun containsKey(key: K) = m.containsKey(key)
    override fun remove(key: K): V? = m.remove(key)
    override fun clear() = m.clear()
    override val size get() = m.size
    override val entries: MutableSet<MutableMap.MutableEntry<K, V>> get() = m.entries
    override val keys: MutableSet<K> get() = m.keys
    override val values: MutableCollection<V> get() = m.values
}
