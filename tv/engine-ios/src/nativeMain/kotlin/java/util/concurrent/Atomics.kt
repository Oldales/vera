package java.util.concurrent.atomic

import kotlin.concurrent.AtomicInt
import kotlin.concurrent.AtomicLong as NativeLong
import kotlin.concurrent.AtomicReference as NativeReference

class AtomicBoolean(v: Boolean = false) {
    private val a = AtomicInt(if (v) 1 else 0)
    fun get() = a.value == 1
    fun set(x: Boolean) { a.value = if (x) 1 else 0 }
    fun getAndSet(x: Boolean) = a.getAndSet(if (x) 1 else 0) == 1
    fun compareAndSet(old: Boolean, new: Boolean) = a.compareAndSet(if (old) 1 else 0, if (new) 1 else 0)
}

class AtomicInteger(v: Int = 0) {
    private val a = AtomicInt(v)
    fun get() = a.value
    fun set(x: Int) { a.value = x }
    fun getAndSet(x: Int) = a.getAndSet(x)
    fun incrementAndGet() = a.addAndGet(1)
    fun getAndIncrement() = a.addAndGet(1) - 1
    fun decrementAndGet() = a.addAndGet(-1)
    fun accumulateAndGet(x: Int, f: (Int, Int) -> Int): Int {
        while (true) {
            val old = get()
            val new = f(old, x)
            if (compareAndSet(old, new)) return new
        }
    }
    fun addAndGet(n: Int) = a.addAndGet(n)
    fun compareAndSet(old: Int, new: Int) = a.compareAndSet(old, new)
}

class AtomicLong(v: Long = 0L) {
    private val a = NativeLong(v)
    fun get() = a.value
    fun set(x: Long) { a.value = x }
    fun getAndSet(x: Long) = a.getAndSet(x)
    fun incrementAndGet() = a.addAndGet(1L)
    fun getAndIncrement() = a.addAndGet(1L) - 1
    fun addAndGet(n: Long) = a.addAndGet(n)
    fun compareAndSet(old: Long, new: Long) = a.compareAndSet(old, new)
    fun updateAndGet(f: (Long) -> Long): Long {
        while (true) {
            val old = get()
            val new = f(old)
            if (compareAndSet(old, new)) return new
        }
    }
}

class AtomicReference<T>(v: T) {
    private val a = NativeReference(v)
    fun get(): T = a.value
    fun set(x: T) { a.value = x }
    fun getAndSet(x: T): T = a.getAndSet(x)
    fun compareAndSet(old: T, new: T) = a.compareAndSet(old, new)
}

class AtomicReferenceArray<T>(private val n: Int) {
    private val a = Array(n) { NativeReference<Any?>(null) }
    @Suppress("UNCHECKED_CAST")
    operator fun get(i: Int): T = a[i].value as T
    operator fun set(i: Int, v: T?) { a[i].value = v }
    fun length() = n
}
