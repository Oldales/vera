package com.notdxbi.dxbi.tv

import java.util.concurrent.Future
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/**
 * Getting a torrent's details from peers takes up to a minute when nobody answers. Only the newest opening counts:
 * the one before is cancelled, and where it can't stop at once it finishes on a thread of its own, so it never holds
 * up the next one. A few at most run at the same time.
 */
internal class TorrentLookups(threads: Int = 3, private val now: () -> Long = System::currentTimeMillis) {

    /** One opening ([key]: "<hash>/<file asked for>"); the same torrent opened again is another one */
    class Opening(val key: String) {
        /** When its details were first asked for (0: not yet) */
        @Volatile var startedAt = 0L
            internal set
        @Volatile internal var task: Future<*>? = null
    }

    private val pool = ThreadPoolExecutor(threads, threads, 30L, TimeUnit.SECONDS, LinkedBlockingQueue()) { task ->
        Thread(task, "dxbi-torrent-lookup").apply { isDaemon = true }
    }.apply { allowCoreThreadTimeOut(true) }

    @Volatile var current: Opening? = null
        private set

    fun isCurrent(opening: Opening) = current === opening

    /** Opens [key] in place of the one before; [work] runs off this thread, unless another one came first */
    @Synchronized
    fun open(key: String, work: (Opening) -> Unit) {
        cancel()
        val opening = Opening(key)
        current = opening
        opening.task = pool.submit { if (isCurrent(opening)) work(opening) }
    }

    /** Its details are being asked for now: the wait for them starts here, not when it was queued */
    fun asking(opening: Opening) {
        opening.startedAt = now()
    }

    @Synchronized
    fun cancel() {
        val before = current
        current = null
        before?.task?.cancel(true)
    }

    /** How long a player that asked for [key] at [askedAt] still waits, [limitMs] from the lookup's own start */
    fun timeLeft(key: String, askedAt: Long, limitMs: Long): Long {
        val started = current?.takeIf { it.key == key }?.startedAt ?: 0L
        return (if (started > 0L) started else askedAt) + limitMs - now()
    }
}
