package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.Format
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.supervisorScope
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** One candidate copy to probe during parallel open (URL + request headers). */
data class BorrowCopySpec(
    val url: String,
    val headers: Map<String, String>,
)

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
    /** [BorrowRules.regionRank] of its track */
    val region: Int = 0,
    /** True when the copy uses the single-piece sequential MKV fallback. */
    val sequentialOnly: Boolean = false,
) {
    /** Drops any open HTTP socket while retaining only the parsed index and guard facts. */
    fun closeLink() {
        link?.close()
        link = null
    }

    /** What's kept of it without a connection */
    fun index() = BorrowSpare(copy, file, trackIndex, format, host, ledUrl, lastDispositions, link?.size ?: -1L, sequentialOnly)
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
    /** How long its file was: the index is only good for that one */
    val size: Long,
    /** True when the spare must be read sequentially (single-piece host). */
    val sequentialOnly: Boolean = false,
) {
    /** What comparing it with the video came to ([BorrowCompare]). The same two files have one, however often they're opened. */
    var known = BorrowKnown()
    var fit get() = known.fit; set(v) { known.fit = v }
    var pieces get() = known.pieces; set(v) { known.pieces = v }
    var hits get() = known.hits; set(v) { known.hits = v }
    var listen get() = known.listen; set(v) { known.listen = v }
    var apart get() = known.apart; set(v) { known.apart = v }
    var anyway get() = known.anyway; set(v) { known.anyway = v }
}

/** What's known of how a copy's sound goes with the video. Nothing of its file, link or index. */
internal class BorrowKnown {
    var fit: BorrowFit? = null
    /** What's known of where it fits, and can be found out further ([BorrowCompare.more]) */
    var pieces: BorrowPieces? = null
    /** Where it was found, by place, when that wasn't enough to tell, and what listening on makes of it ([BorrowCompare.listen]) */
    var hits: Map<Long, Long> = emptyMap()
    var listen: BorrowListen? = null
    /** It was asked whether it's in pieces ([BorrowListen.asksPieces]) */
    var apart = false
    /** The viewer has it played although it can't be told whether it fits */
    var anyway = false
    /** How much is compared at a place: it goes by both files' sounds, and the video's can be closed by the time it's asked for again */
    var pieceMs: Long? = null
}

internal class BorrowOpenOutcome(
    val winner: BorrowOpened?,
    val spare: BorrowSpare?,
    val openWallMs: Long,
    val openRequests: Int,
    val openBytes: Long,
    val openedCount: Int,
    val refusedOverCap: Int,
    val allRefusedFallback: Boolean,
    /** The other copies that could lend theirs, the best first, when they were asked for */
    val others: List<BorrowSpare> = emptyList(),
)

/**
 * Opens up to [BorrowRules.MOST_COPIES] candidate headers concurrently, waits up to [settleMs] after the
 * first fitting copy that sends pieces arrives (capped by [openMs] total), ranks the winner and optional spare, and closes
 * every loser (plus the spare's socket) immediately. No more than [atOnce] are opened or held open at a time: one that's no good
 * makes room for the next.
 */
internal object BorrowPool {
    /** For a service that takes its time to answer: with a first copy open it's [SETTLE_MS] */
    const val OPEN_MS = 15_000L
    const val SETTLE_MS = 800L

    private data class Result(val index: Int, val opened: BorrowOpened?)

    suspend fun openParallel(
        copies: List<BorrowCopySpec>,
        videoHost: String,
        stillAllowed: () -> Boolean,
        openOne: suspend (copy: BorrowCopySpec, registerCancel: (() -> Unit) -> Unit, addStats: (Int, Long) -> Unit) -> BorrowOpened?,
        openMs: Long = OPEN_MS,
        settleMs: Long = SETTLE_MS,
        atOnce: Int = BorrowRules.MOST_COPIES,
        nowMs: () -> Long = { System.nanoTime() / 1_000_000 },
        /** How long the video is, when copies of another length were let in ([BorrowRules.lengthFits]) */
        videoMs: Long = 0L,
        keepOthers: Boolean = false,
    ): BorrowOpenOutcome {
        val list = copies.take(BorrowRules.MOST_COPIES)
        if (list.isEmpty() || !stillAllowed()) {
            return BorrowOpenOutcome(null, null, 0L, 0, 0L, 0, 0, false)
        }
        val startedAt = nowMs()
        val results = Channel<Result>(Channel.UNLIMITED) { it.opened?.closeLink() } // (one that came as the wait ended)
        val cancels = Array<(() -> Unit)?>(list.size) { null }
        val cancelLock = Any()
        var cancelledAll = false
        val collected = java.util.TreeMap<Int, BorrowOpened>() // (in the page's order, whoever came first)
        val totalRequests = java.util.concurrent.atomic.AtomicInteger(0)
        val totalBytes = java.util.concurrent.atomic.AtomicLong(0L)
        var winner: BorrowOpened? = null
        var spare: BorrowSpare? = null
        var others = emptyList<BorrowSpare>()
        var refusedOverCap = 0
        var allRefusedFallback = false
        var handedOff = false

        try {
            val room = Semaphore(atOnce.coerceAtLeast(1))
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
                        room.acquire()
                        try {
                            got = openOne(copy, { stop ->
                                val alreadyCancelled = synchronized(cancelLock) {
                                    if (cancelledAll) true else { cancels[idx] = stop; false }
                                }
                                if (alreadyCancelled) stop()
                            }, addStats)
                            got?.let { addStats(it.requests, it.bytes) }
                        } finally {
                            val stop = synchronized(cancelLock) { cancels[idx].also { cancels[idx] = null } }
                            if (got == null) { stop?.invoke(); room.release() }
                            // (also when it threw: the others aren't kept waiting for it)
                            results.trySend(Result(idx, got))
                        }
                    }
                }

                try {
                    var received = 0
                    var settleDeadlineMs = Long.MAX_VALUE
                    val hardDeadlineMs = nowMs() + openMs
                    // (those still waiting for room won't get it once as many fit as may be held)
                    while (received < list.size && collected.size < atOnce) {
                        val now = nowMs()
                        val remaining = minOf(hardDeadlineMs, settleDeadlineMs) - now
                        if (remaining <= 0L) break
                        val res = withTimeoutOrNull(remaining) { results.receive() } ?: break
                        received++
                        val item = res.opened
                        if (item != null) {
                            collected[res.index] = item
                            // (a last resort is no reason to stop waiting for a copy that sends pieces)
                            if (settleDeadlineMs == Long.MAX_VALUE && !item.sequentialOnly) {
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
                        // Each one is through before the last look: none is left open that came a moment too late.
                        jobs.forEach { it.join() }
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
                val candidates = collected.values.map { o ->
                    BorrowCandidate(
                        item = o,
                        cost = o.cost,
                        host = o.host,
                        sameHostAsVideo = videoKey.isNotEmpty() && BorrowRules.sameServiceKey(o.host) == videoKey,
                        channels = o.format.channelCount.coerceAtLeast(0),
                        region = o.region,
                        sequentialOnly = o.sequentialOnly,
                        sameLength = videoMs == 0L || BorrowRules.sameLength(videoMs, o.file.durationMs),
                    )
                }
                refusedOverCap = collected.values.count { !BorrowRules.underCap(true, it.cost, it.sequentialOnly) }
                val choice = BorrowRules.selectPair(candidates)
                if (choice != null) {
                    winner = choice.winner
                    allRefusedFallback = choice.allOverCapFallback
                    spare = choice.spare?.index()
                    if (keepOthers) others = BorrowRules.rank(candidates).map { it.item }.filter { it !== choice.winner }.map { it.index() }
                    // Only the winner stays open. Of the spare there's just the index.
                    for (item in collected.values) if (item !== winner) item.closeLink()
                    handedOff = true
                }
            }
        } finally {
            if (!handedOff) {
                for (item in collected.values) item.closeLink()
                winner = null
                spare = null
                others = emptyList()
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
            others = others,
        )
    }
}
