package com.notdxbi.dxbi.tv.phone.net

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

/**
 * In-flight request coalescing strategy for [CoalescedCache].
 */
enum class CoalescingMode {
    /**
     * Caller-scoped execution: the first caller executes `fetch` in its own coroutine context while
     * concurrent waiters await its result. If the leader cancels or throws, waiters retry cleanly
     * in a new round rather than inheriting the leader's cancellation/failure.
     */
    LEADER_DRIVEN,

    /**
     * Detached ref-counted execution: callers share a single [Deferred] on an IO scope, cancelling
     * the shared job only when the last waiter leaves (or when [CoalescedCache.clear] cancels flights).
     */
    REF_COUNTED,

    /**
     * Detached shared execution: a single [Deferred] on an IO scope runs to completion for all
     * callers even if the initiating caller cancels, unless explicitly cancelled by [CoalescedCache.clear].
     */
    DETACHED_SHARED,
}

/**
 * Unified thread-safe, coroutine-safe bounded RAM LRU cache with optional TTL, monotonic generation
 * invalidation, and configurable in-flight request coalescing.
 */
class CoalescedCache<K : Any, V : Any>(
    private val maxSize: Int,
    private val defaultTtlMs: Long = 0L,
    private val mode: CoalescingMode = CoalescingMode.LEADER_DRIVEN,
    private val clock: () -> Long = System::currentTimeMillis,
    workScope: CoroutineScope? = null,
) {
    private data class Entry<V>(val value: V, val expiresAtMs: Long)

    private sealed interface LeaderOutcome {
        data class Value(val value: Any?) : LeaderOutcome
        data object Retry : LeaderOutcome
    }

    private class RefFlight(val job: Deferred<Any?>) {
        var waiters: Int = 0
    }

    private val lock = Any()
    private val flightLock = Any()
    private val generation = AtomicLong(0L)
    private val sharedScope: CoroutineScope by lazy {
        workScope ?: CoroutineScope(SupervisorJob() + Dispatchers.IO)
    }

    private val entries = object : LinkedHashMap<K, Entry<V>>(minOf(maxSize, 64).coerceAtLeast(1), 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<K, Entry<V>>?): Boolean = size > maxSize
    }

    private val leaderFlights = ConcurrentHashMap<Any, CompletableDeferred<LeaderOutcome>>()
    private val refFlights = HashMap<Any, RefFlight>()
    private val detachedFlights = ConcurrentHashMap<Any, Deferred<Any?>>()

    fun generation(): Long = generation.get()

    fun size(): Int = synchronized(lock) { entries.size }

    /** Synchronous RAM lookup, evicting expired entries on read. */
    fun get(key: K): V? {
        val now = if (defaultTtlMs > 0L) clock() else 0L
        return synchronized(lock) {
            val hit = entries[key] ?: return@synchronized null
            if (hit.expiresAtMs > 0L) {
                val t = if (now > 0L) now else clock()
                if (t >= hit.expiresAtMs) {
                    entries.remove(key)
                    return@synchronized null
                }
            }
            hit.value
        }
    }

    /** Stores [value] in RAM if [expectedGen] is null or still matches [generation]. */
    fun put(key: K, value: V, ttlMs: Long = defaultTtlMs, expectedGen: Long? = null): Boolean {
        val exp = if (ttlMs > 0L) clock() + ttlMs else 0L
        return synchronized(lock) {
            if (expectedGen != null && generation.get() != expectedGen) return@synchronized false
            entries[key] = Entry(value, exp)
            true
        }
    }

    /** Stores [value] only when [key] is absent (or expired). Returns true if inserted. */
    fun putIfAbsent(key: K, value: V, ttlMs: Long = defaultTtlMs): Boolean {
        val now = clock()
        val exp = if (ttlMs > 0L) now + ttlMs else 0L
        return synchronized(lock) {
            val existing = entries[key]
            if (existing != null && (existing.expiresAtMs == 0L || now < existing.expiresAtMs)) {
                return@synchronized false
            }
            entries[key] = Entry(value, exp)
            true
        }
    }

    fun remove(key: K) {
        synchronized(lock) { entries.remove(key) }
    }

    /**
     * Bumps [generation], clears all RAM entries, and clears (and optionally cancels) in-flight work.
     * Returns the new generation.
     */
    fun clear(cancelInFlight: Boolean = true): Long {
        val nextGen = synchronized(lock) {
            entries.clear()
            generation.incrementAndGet()
        }
        leaderFlights.clear()
        val toCancel = ArrayList<Deferred<*>>()
        synchronized(flightLock) {
            if (cancelInFlight) refFlights.values.forEach { toCancel.add(it.job) }
            refFlights.clear()
        }
        if (detachedFlights.isNotEmpty()) {
            val snap = detachedFlights.values.toList()
            detachedFlights.clear()
            if (cancelInFlight) toCancel.addAll(snap)
        }
        toCancel.forEach { it.cancel() }
        return nextGen
    }

    /**
     * Returns the cached value for [key], or coalesces concurrent fetches using [mode].
     */
    suspend fun getOrFetch(
        key: K,
        flightKey: Any = key,
        ttlMs: Long = defaultTtlMs,
        shouldCache: (V) -> Boolean = { true },
        onCacheHit: ((V) -> Unit)? = null,
        onSharedResult: ((V) -> Unit)? = null,
        retryOnInvalidate: Boolean = false,
        fetch: suspend (startGen: Long) -> V,
    ): V = getOrFetchMapped(
        key = key,
        flightKey = flightKey,
        ttlMs = ttlMs,
        fromCached = { cached ->
            onCacheHit?.invoke(cached)
            cached
        },
        extractCacheValue = { value -> if (shouldCache(value)) value else null },
        onSharedResult = onSharedResult,
        retryOnInvalidate = retryOnInvalidate,
        fetch = fetch,
    )

    /**
     * Returns a mapped result from RAM cache or coalesced in-flight execution, caching only when
     * [extractCacheValue] returns a non-null [V] and [generation] has not advanced.
     *
     * Whoever starts a flight looks in the cache once more: the one before it may have finished since this caller's
     * first look, and its answer would be asked for a second time.
     */
    suspend fun <R> getOrFetchMapped(
        key: K,
        flightKey: Any = key,
        ttlMs: Long = defaultTtlMs,
        fromCached: (V) -> R,
        extractCacheValue: (R) -> V?,
        onSharedResult: ((R) -> Unit)? = null,
        onFlightCancelled: (() -> R)? = null,
        retryOnInvalidate: Boolean = false,
        fetch: suspend (startGen: Long) -> R,
    ): R {
        get(key)?.let { return fromCached(it) }
        return when (mode) {
            CoalescingMode.LEADER_DRIVEN -> runLeaderDriven(
                key = key,
                flightKey = flightKey,
                ttlMs = ttlMs,
                fromCached = fromCached,
                extractCacheValue = extractCacheValue,
                onSharedResult = onSharedResult,
                fetch = fetch,
            )
            CoalescingMode.REF_COUNTED -> runRefCounted(
                key = key,
                flightKey = flightKey,
                ttlMs = ttlMs,
                fromCached = fromCached,
                extractCacheValue = extractCacheValue,
                onSharedResult = onSharedResult,
                retryOnInvalidate = retryOnInvalidate,
                fetch = fetch,
            )
            CoalescingMode.DETACHED_SHARED -> runDetachedShared(
                key = key,
                flightKey = flightKey,
                ttlMs = ttlMs,
                fromCached = fromCached,
                extractCacheValue = extractCacheValue,
                onSharedResult = onSharedResult,
                onFlightCancelled = onFlightCancelled,
                fetch = fetch,
            )
        }
    }

    @Suppress("UNCHECKED_CAST")
    private suspend fun <R> runLeaderDriven(
        key: K,
        flightKey: Any,
        ttlMs: Long,
        fromCached: (V) -> R,
        extractCacheValue: (R) -> V?,
        onSharedResult: ((R) -> Unit)?,
        fetch: suspend (startGen: Long) -> R,
    ): R {
        while (true) {
            val startGen = generation.get()
            val created = CompletableDeferred<LeaderOutcome>()
            val existing = leaderFlights.putIfAbsent(flightKey, created)
            if (existing != null) {
                when (val outcome = existing.await()) {
                    is LeaderOutcome.Value -> {
                        val res = outcome.value as R
                        onSharedResult?.invoke(res)
                        return res
                    }
                    LeaderOutcome.Retry -> {
                        currentCoroutineContext().ensureActive()
                        leaderFlights.remove(flightKey, existing)
                        continue
                    }
                }
            }
            var outcome: LeaderOutcome = LeaderOutcome.Retry
            try {
                val landed = get(key)
                val res = if (landed != null) fromCached(landed) else fetch(startGen)
                if (landed == null) extractCacheValue(res)?.let { put(key, it, ttlMs, expectedGen = startGen) }
                outcome = LeaderOutcome.Value(res)
                return res
            } finally {
                // Remove before waking waiters so a retrying waiter starts a fresh round.
                leaderFlights.remove(flightKey, created)
                created.complete(outcome)
            }
        }
    }

    @Suppress("UNCHECKED_CAST")
    private suspend fun <R> runRefCounted(
        key: K,
        flightKey: Any,
        ttlMs: Long,
        fromCached: (V) -> R,
        extractCacheValue: (R) -> V?,
        onSharedResult: ((R) -> Unit)?,
        retryOnInvalidate: Boolean,
        fetch: suspend (startGen: Long) -> R,
    ): R {
        var retried = false
        while (true) {
            val startGen = generation.get()
            var joined = false
            val flight = synchronized(flightLock) {
                val existing = refFlights[flightKey]
                if (existing != null) {
                    joined = true
                    existing.waiters++
                    existing
                } else {
                    val created = RefFlight(
                        sharedScope.async(start = CoroutineStart.LAZY) {
                            get(key)?.let { return@async fromCached(it) }
                            val res = fetch(startGen)
                            extractCacheValue(res)?.let { put(key, it, ttlMs, expectedGen = startGen) }
                            res
                        },
                    ).also { it.waiters = 1 }
                    refFlights[flightKey] = created
                    created
                }
            }
            flight.job.start()
            try {
                val res = flight.job.await() as R
                if (joined) onSharedResult?.invoke(res)
                return res
            } catch (ce: CancellationException) {
                if (retryOnInvalidate && !retried) {
                    currentCoroutineContext().ensureActive()
                    retried = true
                    continue
                }
                throw ce
            } finally {
                synchronized(flightLock) {
                    flight.waiters--
                    if (flight.waiters == 0) {
                        flight.job.cancel()
                        if (refFlights[flightKey] === flight) refFlights.remove(flightKey)
                    }
                }
            }
        }
    }

    @Suppress("UNCHECKED_CAST")
    private suspend fun <R> runDetachedShared(
        key: K,
        flightKey: Any,
        ttlMs: Long,
        fromCached: (V) -> R,
        extractCacheValue: (R) -> V?,
        onSharedResult: ((R) -> Unit)?,
        onFlightCancelled: (() -> R)?,
        fetch: suspend (startGen: Long) -> R,
    ): R {
        val startGen = generation.get()
        // LAZY async + putIfAbsent avoids ConcurrentHashMap recursive-update hazards.
        val created = sharedScope.async(start = CoroutineStart.LAZY) {
            get(key)?.let { return@async fromCached(it) }
            val res = fetch(startGen)
            extractCacheValue(res)?.let { put(key, it, ttlMs, expectedGen = startGen) }
            res
        }
        val existing = detachedFlights.putIfAbsent(flightKey, created)
        if (existing != null) {
            created.cancel()
            return try {
                val shared = existing.await() as R
                onSharedResult?.invoke(shared)
                shared
            } catch (ce: CancellationException) {
                currentCoroutineContext().ensureActive()
                onFlightCancelled?.invoke() ?: throw ce
            }
        }
        created.invokeOnCompletion { detachedFlights.remove(flightKey, created) }
        created.start()
        return try {
            created.await() as R
        } catch (ce: CancellationException) {
            currentCoroutineContext().ensureActive()
            onFlightCancelled?.invoke() ?: throw ce
        }
    }
}

/**
 * Multi-key batch coalescer for callers (such as [VeraAgeLookup]) that claim a batch of keys at once,
 * execute owned keys in bulk, and await already-in-flight keys owned by concurrent batches.
 */
internal class BatchCoalescer<K : Any> {
    private val lock = Mutex()
    private val inFlight = HashMap<K, CompletableDeferred<Unit>>()

    /**
     * Claims every key in [keys] not currently in flight, runs [executeOwned] for the claimed subset,
     * releases them even on cancellation, and then awaits any keys that were already in flight.
     */
    suspend fun runBatch(
        keys: List<K>,
        shouldClaim: (K) -> Boolean = { true },
        executeOwned: suspend (ownedKeys: List<K>) -> Unit,
    ) {
        if (keys.isEmpty()) return
        val owned = ArrayList<Pair<K, CompletableDeferred<Unit>>>()
        val waitList = ArrayList<CompletableDeferred<Unit>>()

        lock.withLock {
            for (key in keys) {
                if (!shouldClaim(key)) continue
                val existing = inFlight[key]
                if (existing != null) {
                    waitList.add(existing)
                } else {
                    val def = CompletableDeferred<Unit>()
                    inFlight[key] = def
                    owned.add(key to def)
                }
            }
        }

        if (owned.isNotEmpty()) {
            try {
                executeOwned(owned.map { it.first })
            } finally {
                withContext(NonCancellable) {
                    lock.withLock {
                        for ((key, def) in owned) {
                            if (inFlight[key] === def) inFlight.remove(key)
                        }
                    }
                    for ((_, def) in owned) {
                        def.complete(Unit)
                    }
                }
            }
        }

        for (def in waitList) {
            def.await()
        }
    }
}
