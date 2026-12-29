package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.Format
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.supervisorScope
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** One candidate copy to probe during parallel open (URL + request headers). */
internal data class BorrowCopySpec(val url: String, val headers: Map<String, String>)

/** A copy whose header and multipart probe succeeded. [link] is non-null only for the active winner. */
internal class BorrowOpened(
    val copy: BorrowCopySpec,
    val file: BorrowFile,
    val trackIndex: Int,
    val format: Format,
    val cost: BorrowCost?,
    val host: String,
    val ledUrl: String?,
    val lastDispositions: List<String>,
    val requests: Int,
    val bytes: Long,
    @Volatile var link: BorrowLink?,
) {
    /** Drops any open HTTP socket while retaining only the parsed index and guard facts. */
    fun closeLink() {
        link?.close()
        link = null
    }
}

/** One spare index kept after parallel open (no thread, no open socket). */
internal class BorrowSpare(
    val copy: BorrowCopySpec,
    val file: BorrowFile,
    val trackIndex: Int,
    val format: Format,
    val host: String,
    val ledUrl: String?,
    val lastDispositions: List<String>,
)

internal class BorrowOpenOutcome(
    val winner: BorrowOpened?,
    val spare: BorrowSpare?,
    val openWallMs: Long,
    val openRequests: Int,
    val openBytes: Long,
    val openedCount: Int,
    val refusedOverCap: Int,
    val allRefusedFallback: Boolean,
)

/**
 * Opens up to [BorrowRules.MOST_COPIES] candidate headers concurrently, waits up to [settleMs] after the
 * first fitting copy arrives (capped by [openMs] total), ranks the winner and optional spare, and closes
 * every loser (plus the spare's socket) immediately.
 */
internal object BorrowPool {
    const val OPEN_MS = 10_000L
    const val SETTLE_MS = 2_000L

    private data class Result(val index: Int, val opened: BorrowOpened?)

    suspend fun openParallel(
        copies: List<BorrowCopySpec>,
        videoHost: String,
        stillAllowed: () -> Boolean,
        openOne: suspend (copy: BorrowCopySpec, registerCancel: (() -> Unit) -> Unit, addStats: (Int, Long) -> Unit) -> BorrowOpened?,
        openMs: Long = OPEN_MS,
        settleMs: Long = SETTLE_MS,
        nowMs: () -> Long = { System.nanoTime() / 1_000_000 },
    ): BorrowOpenOutcome {
        val list = copies.take(BorrowRules.MOST_COPIES)
        if (list.isEmpty() || !stillAllowed()) {
            return BorrowOpenOutcome(null, null, 0L, 0, 0L, 0, 0, false)
        }
        val startedAt = nowMs()
        val results = Channel<Result>(Channel.UNLIMITED)
        val cancels = Array<(() -> Unit)?>(list.size) { null }
        val cancelLock = Any()
        var cancelledAll = false
        val collected = ArrayList<BorrowOpened>()
        val totalRequests = java.util.concurrent.atomic.AtomicInteger(0)
        val totalBytes = java.util.concurrent.atomic.AtomicLong(0L)
        var winner: BorrowOpened? = null
        var spare: BorrowSpare? = null
        var refusedOverCap = 0
        var allRefusedFallback = false
        var handedOff = false

        try {
            supervisorScope {
                val jobs = list.mapIndexed { idx, copy ->
                    async {
                        var got: BorrowOpened? = null
                        val reported = java.util.concurrent.atomic.AtomicBoolean(false)
                        val addStats: (Int, Long) -> Unit = { r, b ->
                            if (reported.compareAndSet(false, true)) {
                                totalRequests.addAndGet(r)
                                totalBytes.addAndGet(b)
                            }
                        }
                        try {
                            got = openOne(copy, { stop ->
                                val alreadyCancelled = synchronized(cancelLock) {
                                    if (cancelledAll) true else { cancels[idx] = stop; false }
                                }
                                if (alreadyCancelled) stop()
                            }, addStats)
                            if (got != null) {
                                addStats(got.requests, got.bytes)
                                results.trySend(Result(idx, got))
                                got = null
                            } else {
                                results.trySend(Result(idx, null))
                            }
                        } catch (e: CancellationException) {
                            got?.closeLink()
                            got = null
                            results.trySend(Result(idx, null))
                            throw e
                        } finally {
                            synchronized(cancelLock) { cancels[idx] = null }
                            got?.closeLink()
                        }
                    }
                }

                try {
                    var received = 0
                    var settleDeadlineMs = Long.MAX_VALUE
                    val hardDeadlineMs = nowMs() + openMs
                    while (received < list.size) {
                        val now = nowMs()
                        val remaining = minOf(hardDeadlineMs, settleDeadlineMs) - now
                        if (remaining <= 0L) break
                        val res = withTimeoutOrNull(remaining) { results.receive() } ?: break
                        received++
                        val item = res.opened
                        if (item != null) {
                            collected += item
                            if (settleDeadlineMs == Long.MAX_VALUE) {
                                settleDeadlineMs = nowMs() + settleMs
                            }
                        }
                    }
                } finally {
                    withContext(NonCancellable) {
                        val toStop = synchronized(cancelLock) {
                            cancelledAll = true
                            cancels.filterNotNull().also { cancels.fill(null) }
                        }
                        toStop.forEach { it() }
                        jobs.forEach { it.cancel() }
                        // Drain any item that finished right as cancellation fired so no socket leaks.
                        while (true) {
                            val late = results.tryReceive().getOrNull() ?: break
                            late.opened?.closeLink()
                        }
                    }
                }
            }

            val allowedNow = stillAllowed()
            if (allowedNow && collected.isNotEmpty()) {
                val videoKey = BorrowRules.sameServiceKey(videoHost)
                val candidates = collected.map { o ->
                    BorrowCandidate(
                        item = o,
                        cost = o.cost,
                        host = o.host,
                        sameHostAsVideo = videoKey.isNotEmpty() && BorrowRules.sameServiceKey(o.host) == videoKey,
                        channels = o.format.channelCount.coerceAtLeast(0),
                    )
                }
                refusedOverCap = collected.count { it.cost != null && it.cost.estimatedReqPerSec > BorrowRules.MAX_REQ_PER_SEC }
                val choice = BorrowRules.selectPair(candidates)
                if (choice != null) {
                    winner = choice.winner
                    allRefusedFallback = choice.allOverCapFallback
                    val spareItem = choice.spare
                    if (spareItem != null) {
                        // Close the spare's socket immediately: keep only its parsed index and guard facts.
                        spareItem.closeLink()
                        spare = BorrowSpare(
                            copy = spareItem.copy,
                            file = spareItem.file,
                            trackIndex = spareItem.trackIndex,
                            format = spareItem.format,
                            host = spareItem.host,
                            ledUrl = spareItem.ledUrl,
                            lastDispositions = spareItem.lastDispositions,
                        )
                    }
                    // Close and drop every loser immediately.
                    for (item in collected) {
                        if (item !== winner && item !== spareItem) item.closeLink()
                    }
                    handedOff = true
                }
            }
        } finally {
            if (!handedOff) {
                withContext(NonCancellable) {
                    for (item in collected) item.closeLink()
                    winner?.closeLink()
                }
                winner = null
                spare = null
            }
        }
        return BorrowOpenOutcome(
            winner = winner,
            spare = spare,
            openWallMs = (nowMs() - startedAt).coerceAtLeast(0L),
            openRequests = totalRequests.get(),
            openBytes = totalBytes.get(),
            openedCount = collected.size,
            refusedOverCap = refusedOverCap,
            allRefusedFallback = allRefusedFallback,
        )
    }
}
