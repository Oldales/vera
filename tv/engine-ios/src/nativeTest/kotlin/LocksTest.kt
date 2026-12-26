package standin

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout

/** `synchronized` on many threads (EngineLockSpec.lean) */
class LocksTest {
    private class Box { var n = 0 }

    @Test
    fun noTwoThreadsAreInsideTheSameObject() = runBlocking(Dispatchers.IO) {
        // (more objects than places in the table, so some share one)
        val boxes = List(300) { Box() }
        withTimeout(60_000) {
            repeat(16) { t -> launch { repeat(60_000) { i -> val b = boxes[(i * 7 + t) % boxes.size]; locked(b) { b.n++ } } } }
        }
        assertEquals(16 * 60_000, boxes.sumOf { it.n })
        assertEquals(0, Monitors.size())
    }

    @Test
    fun oneObjectManyThreads() = runBlocking(Dispatchers.IO) {
        val box = Box()
        withTimeout(60_000) { repeat(32) { launch { repeat(5_000) { locked(box) { locked(box) { box.n++ } } } } } }
        assertEquals(160_000, box.n)
        assertEquals(0, Monitors.size())
    }

    @Test
    fun aHeldObjectHoldsUpNoOther() = runBlocking(Dispatchers.IO) {
        val held = Box()
        val go = kotlinx.coroutines.CompletableDeferred<Unit>()
        val holder = launch { locked(held) { runBlocking { go.await() } } }
        while (Monitors.size() == 0) delay(1)
        // (every place in the table, the held one's too)
        withTimeout(10_000) { repeat(2_000) { val b = Box(); locked(b) { b.n++ } } }
        assertEquals(1, Monitors.size())
        go.complete(Unit)
        holder.join()
        assertEquals(0, Monitors.size())
    }

    /** As in Java: `synchronized(c)` holds up every change of a synchronized collection, so it can be gone through */
    @Test
    fun aSynchronizedCollectionHasTheLockOfItself() = runBlocking(Dispatchers.IO) {
        for (c in listOf(java.util.Collections.synchronizedSet(HashSet<String>()), java.util.Collections.synchronizedList(ArrayList<String>()))) {
            val busy = List(3) { t -> launch { repeat(20_000) { c.add("$t"); c.remove("$t") } } }
            while (busy.any { it.isActive }) locked(c) {
                val before = c.size
                assertEquals(before, c.toSet().size)
                assertEquals(before, c.size)
            }
            assertEquals(0, c.size)
        }
    }

    @Test
    fun leavesItWhenItsBlockFails() {
        val box = Box()
        assertFailsWith<IllegalStateException> { locked(box) { error("no") } }
        assertEquals(0, Monitors.size())
        assertEquals(1, locked(box) { 1 })
    }

    @Test
    fun aThreadsOwnValue() = runBlocking {
        val made = java.util.concurrent.atomic.AtomicInteger()
        val own = PerThread.withInitial { made.incrementAndGet() }
        assertEquals(own.get(), own.get())
        assertEquals(1, made.get())
        launch(Dispatchers.IO) { own.get() }.join()
        assertEquals(2, made.get())
    }
}
