package com.notdxbi.dxbi.tv.phone.ui

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraPrefetchLevel
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraPrefetchQueue

/** VeraPrefetchQueue: the likeliest first, a few at a time, dropped 10 s (here 600 ms) after leaving the screen */
class VeraPrefetchQueueTest {
    private suspend fun eventually(what: String, check: () -> Boolean) {
        val reached = withTimeoutOrNull(10_000) {
            while (!check()) delay(10)
            true
        }
        assertTrue(what, reached == true)
    }

    @Test
    fun theLikeliestGoFirstThenTheOnesSeenFirstOneAtATime() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val gates = ConcurrentHashMap<String, CompletableDeferred<Unit>>()
        val started = Collections.synchronizedList(ArrayList<String>())
        val q = VeraPrefetchQueue(scope, parallel = 1, graceMs = 60_000) { key, _ ->
            started += key
            gates.getOrPut(key) { CompletableDeferred() }.await()
            true
        }
        listOf("a", "b", "c", "d").forEach(q::show)
        q.want("a", VeraPrefetchLevel.Seen)
        eventually("a starts") { started == listOf("a") }
        q.want("b", VeraPrefetchLevel.Seen)
        q.want("c", VeraPrefetchLevel.Likely)
        q.want("d", VeraPrefetchLevel.Pressed)
        assertEquals("one at a time", listOf("a"), started.toList())
        for ((k, next) in listOf("a" to "d", "d" to "c", "c" to "b")) {
            gates.getOrPut(k) { CompletableDeferred() }.complete(Unit)
            eventually("$next after $k") { started.lastOrNull() == next }
        }
        gates.getOrPut("b") { CompletableDeferred() }.complete(Unit)
        eventually("all done") { listOf("a", "b", "c", "d").all { q.state(it) == "done" } }
        // Done stays done: asked again, it isn't fetched again
        q.want("a", VeraPrefetchLevel.Pressed)
        delay(50)
        assertEquals(listOf("a", "d", "c", "b"), started.toList())
        scope.cancel()
    }

    @Test
    fun offScreenForTheGraceItsFetchStopsUnlessItCameBack() = runBlocking {
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        val started = Collections.synchronizedSet(HashSet<String>())
        val cancelled = Collections.synchronizedSet(HashSet<String>())
        // (timings with room for a slow CI machine: what's checked is the order of things, not their speed)
        val q = VeraPrefetchQueue(scope, parallel = 3, graceMs = 600) { key, _ ->
            try {
                started += key
                CompletableDeferred<Unit>().await()
                true
            } catch (ce: CancellationException) {
                cancelled += key
                throw ce
            }
        }
        q.show("gone")
        q.show("back")
        q.want("gone", VeraPrefetchLevel.Seen)
        q.want("back", VeraPrefetchLevel.Seen)
        eventually("both workers entered") { started.containsAll(listOf("gone", "back")) }
        q.hide("gone")
        q.hide("back")
        q.show("back")
        eventually("gone is dropped and stopped") { q.state("gone") == null && "gone" in cancelled }
        delay(800)
        assertEquals("back on screen keeps its fetch", "fetching", q.state("back"))
        assertTrue("back" !in cancelled)
        // A dropped title's slot is free again
        q.show("next")
        q.want("next", VeraPrefetchLevel.Seen)
        eventually("next worker entered") { "next" in started }
        q.clear()
        eventually("clear stops everything") { "back" in cancelled && "next" in cancelled }
        assertNull(q.state("back"))
        scope.cancel()
    }

    @Test
    fun aGraceThatEndsAHairEarlyByTheClockStillDropsTheTitle() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        // (the clock a few ms behind the delays, as a CI machine's was: the first look comes too soon)
        var lag = 0L
        val q = VeraPrefetchQueue(scope, graceMs = 100, clock = { System.currentTimeMillis() - lag }) { _, _ ->
            CompletableDeferred<Unit>().await()
            true
        }
        q.show("t")
        q.want("t", VeraPrefetchLevel.Seen)
        eventually("fetching") { q.state("t") == "fetching" }
        q.hide("t")
        lag = 20L
        eventually("dropped after all") { q.state("t") == null }
        scope.cancel()
    }

    @Test
    fun aTitleThatLeftTheScreenWaitsUnlessAFingerIsOnIt() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val started = Collections.synchronizedList(ArrayList<String>())
        val q = VeraPrefetchQueue(scope, parallel = 3, graceMs = 60_000) { key, _ ->
            started += key
            true
        }
        // (typing: "Sev" showed a result that's gone by the time its turn comes)
        q.show("passing")
        q.hide("passing")
        q.want("passing", VeraPrefetchLevel.Likely)
        delay(100)
        assertEquals("not on screen: not fetched", emptyList<String>(), started.toList())
        // Back on screen, it goes
        q.show("passing")
        eventually("back on screen") { "passing" in started }
        // A finger on it counts even with no card counted on screen
        q.want("pressed", VeraPrefetchLevel.Pressed)
        eventually("pressed") { "pressed" in started }
        scope.cancel()
    }

    @Test
    fun bannerCanFetchPicturesAfterAPressOnlyFetchedDetails() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val calls = AtomicInteger(0)
        val requests = Collections.synchronizedList(ArrayList<Boolean>())
        // On mobile data a press prefetches details, while the banner can also warm pictures.
        val q = VeraPrefetchQueue(scope, graceMs = 60_000) { _, likely ->
            calls.incrementAndGet()
            requests += likely
            likely
        }
        q.show("t")
        q.want("t", VeraPrefetchLevel.Pressed)
        eventually("details fetched") { calls.get() == 1 && q.state("t") == "idle" }
        q.want("t", VeraPrefetchLevel.Pressed)
        delay(50)
        assertEquals("another press adds no work", 1, calls.get())
        q.want("t", VeraPrefetchLevel.Likely)
        eventually("pictures fetched") { q.state("t") == "done" }
        assertEquals(listOf(false, true), requests.toList())
        scope.cancel()
    }
}
