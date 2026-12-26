package com.notdxbi.dxbi.tv.phone.net

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

class CoalescedCacheTest {

    @Test
    fun lruEvictsLeastRecentlyUsedAndTtlExpiresViaClock() {
        var now = 1_000L
        val cache = CoalescedCache<String, String>(
            maxSize = 2,
            defaultTtlMs = 500L,
            clock = { now },
        )

        cache.put("a", "1")
        cache.put("b", "2")
        // Touch "a" so "b" becomes least recently used
        assertEquals("1", cache.get("a"))
        cache.put("c", "3")

        assertEquals("1", cache.get("a"))
        assertNull("b should be evicted by LRU", cache.get("b"))
        assertEquals("3", cache.get("c"))
        assertEquals(2, cache.size())

        // Advance past TTL -> entries expire on read
        now += 500L
        assertNull(cache.get("a"))
        assertNull(cache.get("c"))
        assertEquals(0, cache.size())

        // putIfAbsent inserts only when missing/expired
        assertTrue(cache.putIfAbsent("x", "first"))
        assertFalse(cache.putIfAbsent("x", "second"))
        assertEquals("first", cache.get("x"))
    }

    /** Looked up right after a caller missed the cache: that is when [landing] runs. */
    private class LandsOnLookup(private val landing: () -> Unit) {
        private var landed = false
        override fun hashCode(): Int {
            if (!landed) {
                landed = true
                landing()
            }
            return 1
        }
        override fun equals(other: Any?) = this === other
    }

    @Test
    fun anAnswerThatLandsBetweenTheMissAndTheFlightIsNotAskedForAgain() = runBlocking {
        for (mode in CoalescingMode.entries) {
            val cache = CoalescedCache<String, String>(maxSize = 8, mode = mode)
            val asked = AtomicInteger()
            val value = cache.getOrFetch("k", flightKey = LandsOnLookup { cache.put("k", "landed") }) {
                asked.incrementAndGet()
                "asked again"
            }
            assertEquals("$mode", "landed", value)
            assertEquals("$mode", 0, asked.get())
            assertEquals("$mode", "landed", cache.get("k"))
        }
    }

    @Test
    fun clearBumpsGenerationAndPreventsStaleInFlightWrites() = runBlocking {
        val cache = CoalescedCache<String, String>(
            maxSize = 8,
            mode = CoalescingMode.LEADER_DRIVEN,
        )
        val started = CompletableDeferred<Unit>()
        val proceed = CompletableDeferred<Unit>()

        val job = async {
            cache.getOrFetch("k") {
                started.complete(Unit)
                proceed.await()
                "stale-value"
            }
        }
        started.await()
        val genAfterClear = cache.clear()
        assertEquals(1L, genAfterClear)
        proceed.complete(Unit)

        assertEquals("stale-value", job.await())
        assertNull("stale write must not populate post-clear cache", cache.get("k"))
    }

    @Test
    fun leaderDrivenCoalescesConcurrentCallersAndRetriesWaiterWhenLeaderCancels() = runBlocking {
        val calls = AtomicInteger(0)
        val cache = CoalescedCache<String, String>(
            maxSize = 8,
            mode = CoalescingMode.LEADER_DRIVEN,
        )

        // 6 concurrent callers coalesce to 1 execution
        val firstBatch = (1..6).map {
            async {
                cache.getOrFetch("shared") {
                    calls.incrementAndGet()
                    delay(40)
                    "ok"
                }
            }
        }.awaitAll()
        assertEquals(1, calls.get())
        assertTrue(firstBatch.all { it == "ok" })

        // Leader cancellation lets waiter start a fresh round cleanly
        val round1Started = CompletableDeferred<Unit>()
        val leader = launch {
            cache.getOrFetch("cancel-key") {
                calls.incrementAndGet()
                round1Started.complete(Unit)
                delay(5_000)
                "never"
            }
        }
        round1Started.await()
        val waiter = async {
            cache.getOrFetch("cancel-key") {
                val n = calls.incrementAndGet()
                "round-$n"
            }
        }
        delay(30)
        leader.cancelAndJoin()
        assertEquals("round-3", waiter.await())
        assertEquals("round-3", cache.get("cancel-key"))
    }

    @Test
    fun refCountedCancelsJobOnlyWhenLastWaiterLeavesAndRetriesOnInvalidate() = runBlocking {
        val cache = CoalescedCache<String, String>(
            maxSize = 8,
            mode = CoalescingMode.REF_COUNTED,
        )

        // Two waiters share one flight; cancelling waiter 1 keeps flight alive for waiter 2
        val started = CompletableDeferred<Unit>()
        val gate = CompletableDeferred<Unit>()
        val flightCancelled = AtomicBoolean(false)
        val executions = AtomicInteger(0)

        val w1 = launch {
            cache.getOrFetch("k1") {
                executions.incrementAndGet()
                started.complete(Unit)
                try {
                    gate.await()
                    "done"
                } catch (ce: CancellationException) {
                    flightCancelled.set(true)
                    throw ce
                }
            }
        }
        started.await()
        val w2 = async { cache.getOrFetch("k1") { error("should join existing flight") } }
        delay(20)
        w1.cancelAndJoin()
        assertFalse("shared flight must survive while w2 still awaits", flightCancelled.get())
        gate.complete(Unit)
        assertEquals("done", w2.await())
        assertEquals(1, executions.get())

        // Single waiter cancelling cancels the underlying detached flight
        val started2 = CompletableDeferred<Unit>()
        val cancelled2 = CompletableDeferred<Unit>()
        val solo = launch {
            cache.getOrFetch("k2") {
                started2.complete(Unit)
                try {
                    delay(5_000)
                    "never"
                } catch (ce: CancellationException) {
                    cancelled2.complete(Unit)
                    throw ce
                }
            }
        }
        started2.await()
        solo.cancelAndJoin()
        cancelled2.await()

        // clear(cancelInFlight = true) with retryOnInvalidate = true retries once transparently
        val attempt = AtomicInteger(0)
        val attempt1Started = CompletableDeferred<Unit>()
        val waiterRetry = async {
            cache.getOrFetch("k3", retryOnInvalidate = true) {
                val n = attempt.incrementAndGet()
                if (n == 1) {
                    attempt1Started.complete(Unit)
                    delay(5_000)
                    "stale"
                } else {
                    "fresh"
                }
            }
        }
        attempt1Started.await()
        cache.clear(cancelInFlight = true)
        assertEquals("fresh", waiterRetry.await())
        assertEquals(2, attempt.get())
    }

    @Test
    fun detachedSharedCoalescesAndFallsBackWhenCleared() = runBlocking {
        val cache = CoalescedCache<String, String>(
            maxSize = 8,
            mode = CoalescingMode.DETACHED_SHARED,
        )
        val started = CompletableDeferred<Unit>()
        val waiter = async {
            cache.getOrFetchMapped(
                key = "d1",
                fromCached = { it },
                extractCacheValue = { it },
                onFlightCancelled = { "cancelled-fallback" },
            ) {
                started.complete(Unit)
                delay(5_000)
                "never"
            }
        }
        started.await()
        cache.clear(cancelInFlight = true)
        assertEquals("cancelled-fallback", waiter.await())
    }

    @Test
    fun batchCoalescerClaimsOwnedSubsetAndAwaitsOverlappingKeys() = runBlocking {
        val coalescer = BatchCoalescer<String>()
        val batch1Started = CompletableDeferred<Unit>()
        val batch1Finish = CompletableDeferred<Unit>()
        val resolved = LinkedHashMap<String, Int>()
        val ownedByBatch2 = mutableListOf<String>()

        val b1 = launch {
            coalescer.runBatch(listOf("a", "b")) { owned ->
                batch1Started.complete(Unit)
                batch1Finish.await()
                owned.forEach { resolved[it] = (resolved[it] ?: 0) + 1 }
            }
        }
        batch1Started.await()

        val b2 = launch {
            coalescer.runBatch(listOf("b", "c")) { owned ->
                ownedByBatch2.addAll(owned)
                owned.forEach { resolved[it] = (resolved[it] ?: 0) + 1 }
            }
        }
        delay(30)
        assertEquals("batch 2 should own only 'c' while 'b' is in flight", listOf("c"), ownedByBatch2)
        assertFalse("batch 2 must still be waiting on 'b'", b2.isCompleted)

        batch1Finish.complete(Unit)
        b1.join()
        b2.join()
        assertEquals(mapOf("a" to 1, "b" to 1, "c" to 1), resolved)
    }
}
