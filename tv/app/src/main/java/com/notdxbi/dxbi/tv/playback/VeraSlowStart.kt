package com.notdxbi.dxbi.tv.playback

/**
 * What came in since a video began to load (VeraThroughput.startFlow). [flowMs] only counts time in which data came;
 * [bestMbps]: the best whole second of any connection; [steadyMs] and [steadyMbps] leave out each connection's own first
 * second, in which it is still getting up to speed.
 */
internal data class VeraStartFlow(
    val flowMs: Long = 0L,
    val bestMbps: Double = 0.0,
    val steadyMs: Long = 0L,
    val steadyMbps: Double = 0.0,
)

/**
 * A connection too slow for the stream (vera/proofs/SlowStartSpec.lean, replayed by VeraSlowStartSpecTest): when the loading
 * screen says so, which lighter stream it names, how long a stop waits and how much is kept behind the picture. Speeds are
 * compared in whole tenths of a Mbit/s, as VeraNetSpeedCore does. Nothing of Android in here.
 */
internal object VeraSlowStart {
    // The loading screen's offer: from 5 s on, with 2 s of data come in
    const val FROM_AGE_MS = 5_000L
    const val FROM_FLOW_MS = 2_000L
    const val FROM_STEADY_MS = 2_000L
    /** Far too slow: the best second under 40% of the file's bitrate, or the steady speed under 65% */
    const val BEST_PERCENT = 40L
    const val STEADY_PERCENT = 65L

    /** A stop on a slow connection waits for 12 s of video (else 3 s: [veraLoadControl]), 15 s at most */
    const val STOP_AHEAD_MS = 12_000L
    /** A stream the loading screen switched to starts with 5 s there (else 1 s) */
    const val START_AHEAD_MS = 5_000L
    const val WAIT_CAP_MS = 15_000L

    /** Kept behind the picture, when that takes under a quarter of the buffer's memory */
    const val BACK_MS = 10_000

    /** The speed an offer goes by: the steady one once there's a second of it, else the best second */
    fun measuredMbps(flow: VeraStartFlow): Double = if (flow.steadyMs >= 1_000L) flow.steadyMbps else flow.bestMbps

    /**
     * (SlowStartSpec.lean's slowStart) [started]: it has played, or could now. A first picture alone is no start, the player
     * draws it as soon as it has it and goes on loading behind it. [fileMbps] 0: unknown
     */
    fun tooSlow(
        ageMs: Long,
        started: Boolean,
        online: Boolean,
        waiting: Boolean,
        dismissed: Boolean,
        fileMbps: Double,
        flow: VeraStartFlow,
    ): Boolean {
        if (started || !online || waiting || dismissed) return false
        val file = veraTenths(fileMbps)
        if (file <= 0L || ageMs < FROM_AGE_MS || flow.flowMs < FROM_FLOW_MS || veraTenths(measuredMbps(flow)) <= 0L) return false
        return veraTenths(flow.bestMbps) * 100 < file * BEST_PERCENT ||
            (flow.steadyMs >= FROM_STEADY_MS && veraTenths(flow.steadyMbps) * 100 < file * STEADY_PERCENT)
    }

    /** How much of a measured speed a stream may take, in percent: Wi-Fi and Ethernet are steadier than the others */
    fun headroomPercent(network: String): Long =
        if (network == "wifi" || network == "ethernet") VeraNetSpeedCore.HEADROOM_FIXED else VeraNetSpeedCore.HEADROOM_MOBILE

    /** The most a stream may weigh on this connection, 0 when nothing was measured: also what a replacement may weigh */
    fun budgetMbps(measuredMbps: Double, network: String): Double =
        if (measuredMbps > 0.0 && measuredMbps.isFinite()) measuredMbps * headroomPercent(network) / 100.0 else 0.0

    fun fits(mbps: Double, measuredMbps: Double, network: String): Boolean {
        val rate = veraTenths(mbps)
        return rate > 0L && rate * 100 <= veraTenths(measuredMbps) * headroomPercent(network)
    }

    /** The first of [lighter] (the page's list, in the picker's order) that is lighter than the file and fits; null: none */
    fun offer(lighter: List<VeraQualityChoice>, fileMbps: Double, measuredMbps: Double, network: String): VeraQualityChoice? =
        lighter.firstOrNull {
            !it.current && it.link.isNotEmpty() && veraTenths(it.mbps) < veraTenths(fileMbps) && fits(it.mbps, measuredMbps, network)
        }

    /**
     * Whether the video goes on (or starts). [ready]: Media3's own rule is content. [stopped]: this is a stop in the
     * middle, not a start or a jump. [fresh]: it came from the loading screen's offer and hasn't begun. [slow]: the
     * connection is measured slower than the file. [full]: no more room, loading stopped by itself.
     */
    fun goesOn(ready: Boolean, stopped: Boolean, fresh: Boolean, slow: Boolean, full: Boolean, aheadMs: Long, waitedMs: Long): Boolean {
        val need = if (stopped) (if (slow) STOP_AHEAD_MS else 0L) else if (fresh) START_AHEAD_MS else 0L
        return ready && (aheadMs >= need || full || waitedMs >= WAIT_CAP_MS)
    }

    /**
     * How much to keep behind the picture, so "back 10 s" doesn't load again. [budgetBytes] or [fileMbps] 0 or less:
     * unknown, and the release's name decides as it did ([heavy]: 4K or a remux).
     */
    fun backMs(budgetBytes: Long, fileMbps: Double, heavy: Boolean): Int {
        val file = veraTenths(fileMbps)
        if (budgetBytes <= 0L || file <= 0L) return if (heavy) 0 else BACK_MS
        val bytes = file * 12_500L * (BACK_MS / 1000)
        return if (bytes * 4 < budgetBytes) BACK_MS else 0
    }
}
