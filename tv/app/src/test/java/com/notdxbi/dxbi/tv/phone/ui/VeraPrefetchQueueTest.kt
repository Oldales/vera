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
    /** What's in [c] now: going through a synchronized collection takes its lock, or a change meanwhile throws */
    private fun now(c: Collection<String>): Set<String> = synchronized(c) { c.toSet() }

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
        val q = VeraPrefetchQueue(scope, parallel = 1, graceMs = 60_000) { key, _, _ ->
            started += key
            gates.getOrPut(key) { CompletableDeferred() }.await()
            true
        }
        listOf("a", "b", "c", "d").forEach(q::show)
        q.want("a", VeraPrefetchLevel.Seen)
        eventually("a starts") { started == listOf("a") }
        q.want("b", VeraPrefetchLevel.Seen)
        q.want("d", VeraPrefetchLevel.Seen)
        q.want("c", VeraPrefetchLevel.Likely)
        assertEquals("one at a time", listOf("a"), started.toList())
        for ((k, next) in listOf("a" to "c", "c" to "b", "b" to "d")) {
            gates.getOrPut(k) { CompletableDeferred() }.complete(Unit)
            eventually("$next after $k") { started.lastOrNull() == next }
        }
        gates.getOrPut("d") { CompletableDeferred() }.complete(Unit)
        eventually("all done") { listOf("a", "b", "c", "d").all { q.state(it) == "done" } }
        // Same or lower level stays done: asked again at Seen, it isn't fetched again
        q.want("a", VeraPrefetchLevel.Seen)
        q.want("c", VeraPrefetchLevel.Seen)
        delay(50)
        assertEquals(listOf("a", "c", "b", "d"), started.toList())
        // Higher level (Pressed after Seen completed) runs once more for heavier work, then stays done
        q.want("a", VeraPrefetchLevel.Pressed)
        eventually("a upgrades to Pressed") { started.toList() == listOf("a", "c", "b", "d", "a") }
        eventually("a done at Pressed") { q.state("a") == "done" }
        q.want("a", VeraPrefetchLevel.Pressed)
        delay(50)
        assertEquals("Pressed does not repeat once completed", listOf("a", "c", "b", "d", "a"), started.toList())
        scope.cancel()
    }

    @Test
    fun aPressAfterSeenCompletesRunsOnceMoreWithPressedLevelAndGetsExtraSlot() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val gates = ConcurrentHashMap<String, CompletableDeferred<Unit>>()
        val calls = Collections.synchronizedList(ArrayList<Pair<String, VeraPrefetchLevel>>())
        val q = VeraPrefetchQueue(scope, parallel = 1, graceMs = 60_000) { key, level, _ ->
            calls += key to level
            gates.getOrPut("$key:$level") { CompletableDeferred() }.await()
            true
        }
        q.show("card")
        q.show("busy")
        q.want("card", VeraPrefetchLevel.Seen)
        eventually("card finishes Seen") {
            gates.getOrPut("card:${VeraPrefetchLevel.Seen}") { CompletableDeferred() }.complete(Unit)
            q.state("card") == "done"
        }
        q.want("busy", VeraPrefetchLevel.Seen)
        eventually("busy fills the normal slot") { calls.lastOrNull() == ("busy" to VeraPrefetchLevel.Seen) }
        // Finger lands on already-Seen card: runs once more at Pressed in the extra slot without waiting for busy.
        q.want("card", VeraPrefetchLevel.Pressed)
        eventually("card runs Pressed immediately") { calls.contains("card" to VeraPrefetchLevel.Pressed) }
        gates.getOrPut("card:${VeraPrefetchLevel.Pressed}") { CompletableDeferred() }.complete(Unit)
        eventually("card done at Pressed") { q.state("card") == "done" }
        q.want("card", VeraPrefetchLevel.Pressed)
        delay(50)
        assertEquals(1, calls.count { it == ("card" to VeraPrefetchLevel.Pressed) })
        gates.getOrPut("busy:${VeraPrefetchLevel.Seen}") { CompletableDeferred() }.complete(Unit)
        scope.cancel()
    }

    @Test
    fun aTitleUnderAFingerStartsAtOnceAndTheOthersWaitForIt() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val gates = ConcurrentHashMap<String, CompletableDeferred<Unit>>()
        val started = Collections.synchronizedList(ArrayList<String>())
        val q = VeraPrefetchQueue(scope, parallel = 2, graceMs = 60_000) { key, _, _ ->
            started += key
            gates.getOrPut(key) { CompletableDeferred() }.await()
            true
        }
        listOf("a", "b", "c").forEach { q.show(it); q.want(it, VeraPrefetchLevel.Seen) }
        eventually("two at a time") { now(started) == setOf("a", "b") }
        q.want("tapped", VeraPrefetchLevel.Pressed)
        eventually("the tapped one doesn't wait") { "tapped" in started }
        // One place is free, but the tapped one has it: the next on screen waits for another
        gates.getOrPut("a") { CompletableDeferred() }.complete(Unit)
        eventually("a is done") { q.state("a") == "done" }
        delay(50)
        assertEquals("queued", q.state("c"))
        gates.getOrPut("tapped") { CompletableDeferred() }.complete(Unit)
        eventually("then it goes") { "c" in started }
        scope.cancel()
    }

    @Test
    fun aFingerOnOnePosterAfterAnotherIsOneTitleMoreAtMost() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val gates = ConcurrentHashMap<String, CompletableDeferred<Unit>>()
        val going = Collections.synchronizedSet(HashSet<String>())
        val q = VeraPrefetchQueue(scope, parallel = 2, graceMs = 60_000) { key, _, _ ->
            going += key
            try {
                gates.getOrPut(key) { CompletableDeferred() }.await()
                true
            } finally {
                going -= key
            }
        }
        listOf("a", "b").forEach { q.show(it); q.want(it, VeraPrefetchLevel.Seen) }
        eventually("two at a time") { now(going) == setOf("a", "b") }
        // (five flicks, each starting on another poster)
        for (n in 1..5) {
            q.show("flick$n")
            q.want("flick$n", VeraPrefetchLevel.Pressed)
            eventually("flick$n goes, and only it") { now(going) == setOf("a", "b", "flick$n") }
        }
        // The ones before it are still wanted, as the cards they are
        assertEquals("queued", q.state("flick1"))
        // A finger on one of them again: it goes at once
        q.want("flick1", VeraPrefetchLevel.Pressed)
        eventually("flick1 again") { now(going) == setOf("a", "b", "flick1") }
        listOf("a", "b", "flick1").forEach { gates.getOrPut(it) { CompletableDeferred() }.complete(Unit) }
        eventually("the others get their turn") { now(going) == setOf("flick2", "flick3") }
        // With only two going there is room for two fingers' titles before one makes way, and then the earlier does
        q.want("flick4", VeraPrefetchLevel.Pressed)
        eventually("one more") { now(going) == setOf("flick2", "flick3", "flick4") }
        gates.getOrPut("flick2") { CompletableDeferred() }.complete(Unit)
        // (its place is free only once the queue has counted it out, a hair after the work ends)
        eventually("flick2 is done") { now(going) == setOf("flick3", "flick4") && q.state("flick2") == "done" }
        q.want("flick5", VeraPrefetchLevel.Pressed)
        eventually("nothing makes way") { now(going) == setOf("flick3", "flick4", "flick5") }
        q.want("late", VeraPrefetchLevel.Pressed)
        eventually("the earlier one does") { now(going) == setOf("flick3", "flick5", "late") }
        scope.cancel()
    }

    @Test
    fun offScreenForTheGraceItsFetchStopsUnlessItCameBack() = runBlocking {
        val scope = CoroutineScope(coroutineContext + SupervisorJob())
        val started = Collections.synchronizedSet(HashSet<String>())
        val cancelled = Collections.synchronizedSet(HashSet<String>())
        // (timings with room for a slow CI machine: what's checked is the order of things, not their speed)
        val q = VeraPrefetchQueue(scope, parallel = 3, graceMs = 600) { key, _, _ ->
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
        val q = VeraPrefetchQueue(scope, graceMs = 100, clock = { System.currentTimeMillis() - lag }) { _, _, _ ->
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
        val q = VeraPrefetchQueue(scope, parallel = 3, graceMs = 60_000) { key, _, _ ->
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
        val q = VeraPrefetchQueue(scope, graceMs = 60_000) { _, _, likely ->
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

    @Test
    fun bannerLikelyRunsOnceAfterCompletedPressAndThenStaysDone() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val calls = Collections.synchronizedList(ArrayList<Pair<VeraPrefetchLevel, Boolean>>())
        val q = VeraPrefetchQueue(scope, graceMs = 60_000) { _, level, likely ->
            calls += level to likely
            true
        }
        q.show("banner")
        q.want("banner", VeraPrefetchLevel.Pressed)
        eventually("pressed completes") { q.state("banner") == "done" }
        q.want("banner", VeraPrefetchLevel.Likely)
        eventually("likely upgrade runs once") { calls.size == 2 && q.state("banner") == "done" }
        q.want("banner", VeraPrefetchLevel.Likely)
        q.want("banner", VeraPrefetchLevel.Pressed)
        delay(50)
        assertEquals(
            listOf(VeraPrefetchLevel.Pressed to false, VeraPrefetchLevel.Pressed to true),
            calls.toList(),
        )
        scope.cancel()
    }
}
