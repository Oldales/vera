package java.util.concurrent

import kotlin.concurrent.Volatile
import kotlinx.atomicfu.locks.reentrantLock
import kotlinx.atomicfu.locks.withLock
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull

/** Whoever goes through it sees it as it was then */
class CopyOnWriteArrayList<T>() : AbstractMutableList<T>() {
    constructor(from: Collection<T>) : this() { held = from.toList() }

    private val lock = reentrantLock()
    @Volatile private var held: List<T> = emptyList()
    private inline fun <R> change(block: (MutableList<T>) -> R): R = lock.withLock { held.toMutableList().let { new -> block(new).also { held = new } } }

    override val size get() = held.size
    override fun get(index: Int) = held[index]
    override fun set(index: Int, element: T): T = change { it.set(index, element) }
    override fun add(element: T): Boolean = change { it.add(element) }
    override fun add(index: Int, element: T) = change { it.add(index, element) }
    override fun removeAt(index: Int): T = change { it.removeAt(index) }
    override fun clear() = change { it.clear() }
    override fun iterator(): MutableIterator<T> = held.toMutableList().iterator()
}

enum class TimeUnit(val ms: Long) { MILLISECONDS(1), SECONDS(1000) }

class CountDownLatch(count: Int) {
    private val left = kotlinx.atomicfu.atomic(count)
    private val open = CompletableDeferred<Unit>().also { if (count == 0) it.complete(Unit) }
    val count get() = left.value.toLong()
    fun countDown() { if (left.decrementAndGet() == 0) open.complete(Unit) }
    fun await() = runBlocking { open.await() }
    fun await(time: Long, unit: TimeUnit): Boolean = runBlocking { withTimeoutOrNull(time * unit.ms) { open.await() } != null }
}

object Executors {
    /** A thread for each piece of work */
    class Pool(private val made: (() -> Unit) -> java.lang.Thread) {
        fun execute(work: () -> Unit) = made(work).start()
        fun shutdownNow() {}
    }
    fun newCachedThreadPool(made: (() -> Unit) -> java.lang.Thread) = Pool(made)
}
