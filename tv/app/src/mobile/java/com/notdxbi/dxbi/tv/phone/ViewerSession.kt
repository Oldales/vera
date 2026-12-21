package com.notdxbi.dxbi.tv.phone

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicLong
import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.EmptyCoroutineContext

/**
 * Three-tier session cleanup registry separating viewer-switch, account-change / sign-out,
 * and API key-change cleanups. Preserves registration order and deduplicates by [name].
 */
class SessionCleanupRegistry {
    private val lock = Any()
    private val viewerCleanups = LinkedHashMap<String, () -> Unit>()
    private val accountCleanups = LinkedHashMap<String, (signingOut: Boolean) -> Unit>()
    private val keyChangeCleanups = LinkedHashMap<String, () -> Unit>()

    fun registerViewerCleanup(name: String, block: () -> Unit) {
        synchronized(lock) { viewerCleanups[name] = block }
    }

    fun registerAccountCleanup(name: String, block: (signingOut: Boolean) -> Unit) {
        synchronized(lock) { accountCleanups[name] = block }
    }

    fun registerKeyChangeCleanup(name: String, block: () -> Unit) {
        synchronized(lock) { keyChangeCleanups[name] = block }
    }

    fun viewerCleanupNames(): List<String> = synchronized(lock) { viewerCleanups.keys.toList() }

    fun accountCleanupNames(): List<String> = synchronized(lock) { accountCleanups.keys.toList() }

    fun keyChangeCleanupNames(): List<String> = synchronized(lock) { keyChangeCleanups.keys.toList() }

    fun runViewerCleanups() {
        val snapshot = synchronized(lock) { viewerCleanups.values.toList() }
        for (block in snapshot) block()
    }

    fun runAccountCleanups(signingOut: Boolean) {
        val snapshot = synchronized(lock) { accountCleanups.values.toList() }
        for (block in snapshot) block(signingOut)
    }

    fun runKeyChangeCleanups() {
        val snapshot = synchronized(lock) { keyChangeCleanups.values.toList() }
        for (block in snapshot) block()
    }
}

/**
 * Pure-Kotlin viewer & account session lifecycle coordinator extracted from [Stremio].
 *
 * Owns:
 * - A child [viewerScope] linked to [parentScope] via [SupervisorJob] so every viewer-scoped coroutine
 *   cancels atomically on [resetViewerScope] / [onViewerSwitch] while parent-scope account collectors survive.
 * - Serialized profile-switch state ([switchLock], [switching]) and buffered field-update replay
 *   ([beginSwitch] / [onFieldUpdate] / [endSwitch]).
 * - Monotonic [viewerGeneration] and [accountGeneration] counters.
 * - Two-tier [cleanup] registry for viewer-scoped vs account-scoped state resets.
 */
internal class ViewerSession(private val parentScope: CoroutineScope) {
    private val scopeLock = Any()
    private val switchStateLock = Any()

    val switchLock = Mutex()
    val cleanup = SessionCleanupRegistry()

    val viewerGeneration = AtomicLong(0L)
    val accountGeneration = AtomicLong(0L)
    val keyChangeGeneration = AtomicLong(0L)

    @Volatile
    var switching: Boolean = false
        private set

    private val held = LinkedHashMap<String, JSONObject>()
    private val handlers = LinkedHashMap<String, (JSONObject) -> Unit>()
    private val fieldSeq = HashMap<String, Long>()
    private var fieldSeqCounter = 0L

    @Volatile
    private var _viewerScope: CoroutineScope = newViewerScope()

    /** Child scope for all viewer-lifetime work; replaced and cancelled atomically on viewer switch. */
    val viewerScope: CoroutineScope
        get() = _viewerScope

    private fun newViewerScope(): CoroutineScope =
        CoroutineScope(parentScope.coroutineContext + SupervisorJob(parentScope.coroutineContext[Job]))

    fun registerViewerCleanup(name: String, block: () -> Unit) =
        cleanup.registerViewerCleanup(name, block)

    fun registerAccountCleanup(name: String, block: (signingOut: Boolean) -> Unit) =
        cleanup.registerAccountCleanup(name, block)

    fun registerKeyChangeCleanup(name: String, block: () -> Unit) =
        cleanup.registerKeyChangeCleanup(name, block)

    /** Launches a coroutine bound to the current [viewerScope]. */
    fun launchForViewer(
        context: CoroutineContext = EmptyCoroutineContext,
        start: CoroutineStart = CoroutineStart.DEFAULT,
        block: suspend CoroutineScope.() -> Unit,
    ): Job = viewerScope.launch(context, start, block)

    /**
     * Atomically swaps [viewerScope] to a fresh child of [parentScope], increments [viewerGeneration],
     * and cancels every coroutine running in the previous viewer scope.
     */
    fun resetViewerScope(): Long {
        val previous: CoroutineScope
        val nextGen: Long
        synchronized(scopeLock) {
            previous = _viewerScope
            _viewerScope = newViewerScope()
            nextGen = viewerGeneration.incrementAndGet()
        }
        previous.cancel()
        return nextGen
    }

    /** Registers the live-update consumer for a profile-scoped engine state [field]. */
    fun registerFieldHandler(field: String, handler: (JSONObject) -> Unit) {
        synchronized(switchStateLock) {
            handlers[field] = handler
        }
    }

    /**
     * Delivers an incoming engine state update for [field], or buffers the latest value while
     * [switching] is true so it replays once [endSwitch] completes.
     */
    fun onFieldUpdate(field: String, live: JSONObject) {
        val handler = synchronized(switchStateLock) {
            if (switching) {
                held[field] = live
                return
            }
            fieldSeq[field] = ++fieldSeqCounter
            held.remove(field)
            handlers[field]
        }
        handler?.invoke(live)
    }

    /** Invokes the registered handler for [field] directly (used by post-switch re-reads). */
    fun replayFieldNow(field: String, live: JSONObject) {
        val handler = synchronized(switchStateLock) { handlers[field] }
        handler?.invoke(live)
    }

    /** Marks the start of a viewer switch and clears any stale buffered field updates. */
    fun beginSwitch() {
        synchronized(switchStateLock) {
            held.clear()
            switching = true
        }
    }

    /**
     * Marks the end of a viewer switch and replays any field updates buffered during the switch
     * in arrival order (with the latest payload per field), skipping any field superseded by a
     * newer live update or invalidated by an account change.
     */
    fun endSwitch() {
        val toReplay = synchronized(switchStateLock) {
            switching = false
            val snapshot = held.entries.map { (k, v) ->
                val token = ++fieldSeqCounter
                fieldSeq[k] = token
                Triple(k, v, token)
            }
            held.clear()
            snapshot
        }
        for ((field, live, token) in toReplay) {
            val handler = synchronized(switchStateLock) {
                if (fieldSeq[field] == token) handlers[field] else null
            }
            handler?.invoke(live)
        }
    }

    /** Cancels all viewer-scoped work, bumps [viewerGeneration], and runs all viewer cleanups. */
    fun onViewerSwitch(): Long {
        val gen = resetViewerScope()
        cleanup.runViewerCleanups()
        return gen
    }

    /**
     * Bumps [accountGeneration], clears any buffered switch-held field updates, resets viewer scope
     * + runs viewer cleanups, then runs all account-scoped cleanups with [signingOut].
     */
    fun onAccountChange(signingOut: Boolean): Long {
        val acctGen = accountGeneration.incrementAndGet()
        synchronized(switchStateLock) {
            held.clear()
            fieldSeq.clear()
            ++fieldSeqCounter
        }
        onViewerSwitch()
        cleanup.runAccountCleanups(signingOut)
        return acctGen
    }

    /** Bumps [keyChangeGeneration] and runs all API key-change cleanups. */
    fun onKeyChange(): Long {
        val gen = keyChangeGeneration.incrementAndGet()
        cleanup.runKeyChangeCleanups()
        return gen
    }

    suspend fun <T> withSwitchLock(block: suspend () -> T): T = switchLock.withLock { block() }
}
