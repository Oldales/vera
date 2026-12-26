package java.util

import kotlin.experimental.ExperimentalNativeApi
import kotlin.native.identityHashCode

/** Which language: `getDefault()` is the phone's own, also when the app isn't in it (dates and numbers are) */
class Locale private constructor(private val tag: String) {
    fun toLanguageTag(): String = tag
    override fun toString() = tag
    override fun equals(other: Any?) = other is Locale && other.tag == tag
    override fun hashCode() = tag.hashCode()

    companion object {
        val ROOT = Locale("")
        val US = Locale("en-US")
        val ENGLISH = Locale("en")
        /** A test's own, in place of the phone's */
        internal var chosen: Locale? = null
        fun getDefault(): Locale = chosen ?: Locale(standin.phoneLanguage())
        fun forLanguageTag(tag: String): Locale = Locale(tag)
    }
}

/** Goes by which object it is, not by what's in it */
class IdentityHashMap<K : Any, V>(size: Int = 16) {
    private class Key(val v: Any) {
        override fun equals(other: Any?) = other is Key && other.v === v
        @OptIn(ExperimentalNativeApi::class)
        override fun hashCode() = v.identityHashCode()
    }

    private val m = HashMap<Key, V>(size)
    val size get() = m.size
    operator fun get(k: K): V? = m[Key(k)]
    operator fun set(k: K, v: V) { m[Key(k)] = v }
    fun put(k: K, v: V): V? = m.put(Key(k), v)
    fun containsKey(k: K) = m.containsKey(Key(k))
    fun getValue(k: K): V = m.getValue(Key(k))
}

class UUID private constructor(private val s: String) {
    override fun toString() = s

    companion object {
        @OptIn(kotlin.uuid.ExperimentalUuidApi::class)
        fun randomUUID() = UUID(kotlin.uuid.Uuid.random().toString())
    }
}

class Date(val time: Long = standin.nowMs())
