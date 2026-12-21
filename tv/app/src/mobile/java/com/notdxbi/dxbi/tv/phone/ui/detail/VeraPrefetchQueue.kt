package com.notdxbi.dxbi.tv.phone.ui.detail

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

// Kept free of Android and Compose for the JVM tests (VeraPrefetchQueueTest.kt); VeraTitlePrefetch.kt is the app's.

/** How likely a title on screen is to be opened: the likelier first in the queue */
internal enum class VeraPrefetchLevel { Seen, Likely, Pressed }

/**
 * The titles whose pages are fetched ahead while their cards are on screen. A few at a time, the likeliest first,
 * then the ones that came on screen first; one that has left the screen waits (unless a finger is on it). A title off
 * screen for [graceMs] is dropped, and its fetch stops if it's still going (what it already fetched stays in the caches). [work] returns false when it left something for later
 * (pictures on mobile data): it runs again if the title becomes likelier.
 */
internal class VeraPrefetchQueue(
    private val scope: CoroutineScope,
    private val parallel: Int = 3,
    private val graceMs: Long = 10_000L,
    private val clock: () -> Long = System::currentTimeMillis,
    private val work: suspend (key: String, likely: Boolean) -> Boolean,
) {
    private class Want(val key: String) {
        var level = VeraPrefetchLevel.Seen
        var asked = false
        var seq = 0L
        var onScreen = 0
        var leftAt: Long? = null
        var job: Job? = null
        var likely = false
        var tried: VeraPrefetchLevel? = null
        var triedLikely = false
        var complete = false
        // (a title starts only while it's on screen, or under a finger: typing goes through titles in a blink)
        val pending get() = asked && job == null && !complete && (tried == null || level > tried!! || (likely && !triedLikely)) &&
            (onScreen > 0 || level == VeraPrefetchLevel.Pressed)
    }

    private val lock = Any()
    private val wants = HashMap<String, Want>()
    private var running = 0
    private var nextSeq = 0L

    /** A card for [key] came on screen */
    fun show(key: String) {
        val start = synchronized(lock) {
            val w = wants.getOrPut(key) { Want(key) }
            w.onScreen++
            w.leftAt = null
            next()
        }
        start.forEach { it.start() }
    }

    /** A card for [key] left the screen: dropped after [graceMs] unless it's back by then */
    fun hide(key: String) {
        synchronized(lock) {
            val w = wants[key] ?: return
            w.onScreen = (w.onScreen - 1).coerceAtLeast(0)
            if (w.onScreen > 0) return
            w.leftAt = clock()
        }
        scope.launch {
            delay(graceMs)
            drop(key)
        }
    }

    /** Fetch [key] ahead, at least as [level] (a card on screen long enough, the banner's title, a finger on it) */
    fun want(key: String, level: VeraPrefetchLevel) {
        val start = synchronized(lock) {
            val w = wants.getOrPut(key) { Want(key).also { it.leftAt = clock() } }
            if (level == VeraPrefetchLevel.Likely) w.likely = true
            if (!w.asked || level > w.level) {
                w.level = maxOf(level, w.level)
                w.asked = true
                w.seq = nextSeq++
            }
            next()
        }
        start.forEach { it.start() }
        // (asked for with no card counted on screen: dropped as one off screen would be)
        if (synchronized(lock) { wants[key]?.onScreen == 0 }) scope.launch {
            delay(graceMs)
            drop(key)
        }
    }

    /** Drops everything (another profile or account) */
    fun clear() {
        val jobs = synchronized(lock) {
            val j = wants.values.mapNotNull { it.job }
            wants.clear()
            j
        }
        jobs.forEach { it.cancel() }
    }

    /** What's queued or fetching (for the tests) */
    internal fun state(key: String): String? = synchronized(lock) {
        val w = wants[key] ?: return null
        when {
            w.job != null -> "fetching"
            w.complete -> "done"
            w.pending -> "queued"
            else -> "idle"
        }
    }

    private fun drop(key: String) {
        var again = 0L
        val job = synchronized(lock) {
            val w = wants[key] ?: return
            val left = w.leftAt ?: return
            if (w.onScreen > 0) return
            // (the delay that brought us here keeps another clock than [clock]: a hair early by this one, look
            // again for what's left, or the title would never be dropped)
            val wait = graceMs - (clock() - left)
            if (wait > 0) {
                again = wait
                null
            } else {
                wants.remove(key)
                w.job
            }
        }
        if (again > 0) {
            scope.launch {
                delay(again)
                drop(key)
            }
            return
        }
        job?.cancel()
    }

    /** The jobs to start (under [lock]; started outside it) */
    private fun next(): List<Job> {
        val out = ArrayList<Job>()
        while (running < parallel) {
            val w = wants.values.filter { it.pending }
                .maxWithOrNull(compareBy<Want> { it.level }.thenByDescending { it.seq }) ?: break
            val likely = w.likely
            w.tried = w.level
            w.triedLikely = likely
            running++
            val ok = BooleanArray(1)
            val job = scope.launch(start = CoroutineStart.LAZY) {
                try {
                    ok[0] = work(w.key, likely)
                } catch (ce: CancellationException) {
                    throw ce
                } catch (_: Exception) {
                    // (best effort: the page fetches what it needs itself)
                }
            }
            // (on completion, not in the job: a job cancelled before it started never runs its body)
            job.invokeOnCompletion {
                val more = synchronized(lock) {
                    running--
                    if (w.job === job) w.job = null
                    if (ok[0]) w.complete = true
                    next()
                }
                more.forEach { it.start() }
            }
            w.job = job
            out += job
        }
        return out
    }
}
