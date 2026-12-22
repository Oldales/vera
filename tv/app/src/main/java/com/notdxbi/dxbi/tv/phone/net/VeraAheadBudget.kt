package com.notdxbi.dxbi.tv.phone.net

/**
 * How often an addon's server may be asked for streams early. Addons limit each connection (AIOStreams allows 10
 * stream requests in 15 seconds unless its host says otherwise, some public hosts one a minute after the first 100),
 * so early searches stay far below that: [LIMITS], counted together with the page's own requests, which are never
 * held back. After "too many requests" the server gets no early search for at least [BUSY_MS], and the same address
 * isn't searched early twice within [AGAIN_MS], whatever came back. The rule is proved in
 * vera/proofs/AheadBudgetSpec.lean.
 *
 * Not thread-safe: [VeraStreamKeep] calls it under its own lock.
 */
internal class VeraAheadBudget {
    class Limit(val windowMs: Long, val most: Int)

    private class Server {
        val asks = ArrayDeque<Long>()
        var hold = Long.MIN_VALUE
    }

    private val servers = HashMap<String, Server>()
    private val searched = HashMap<String, Long>()

    /** The page asked [host] for streams */
    fun asked(host: String, now: Long) {
        val s = servers.getOrPut(host) { Server() }
        s.asks.addLast(now)
        while (s.asks.isNotEmpty() && now - s.asks.first() >= LONGEST_MS) s.asks.removeFirst()
    }

    /** True when [key] at [host] may be searched early now: it counts as asked from here on */
    fun take(host: String, key: String, now: Long): Boolean {
        searched.entries.removeAll { now - it.value >= AGAIN_MS }
        if (key in searched) return false
        val s = servers[host]
        if (s != null && (now < s.hold || LIMITS.any { l -> s.asks.count { now - it < l.windowMs } >= l.most })) return false
        searched[key] = now
        asked(host, now)
        return true
    }

    /** [host] said "too many requests", and maybe for how long ([retryAfterS]) */
    fun busy(host: String, retryAfterS: Long?, now: Long) {
        val s = servers.getOrPut(host) { Server() }
        s.hold = maxOf(s.hold, now + ((retryAfterS ?: 0L).coerceIn(0L, BUSY_MOST_MS / 1_000) * 1_000).coerceAtLeast(BUSY_MS))
    }

    companion object {
        val LIMITS = listOf(Limit(60_000L, 4), Limit(3_600_000L, 20))
        private val LONGEST_MS = LIMITS.maxOf { it.windowMs }
        const val AGAIN_MS = 10 * 60_000L
        const val BUSY_MS = 10 * 60_000L
        const val BUSY_MOST_MS = 6 * 3_600_000L
    }
}
