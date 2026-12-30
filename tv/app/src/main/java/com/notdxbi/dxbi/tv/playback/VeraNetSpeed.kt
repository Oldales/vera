package com.notdxbi.dxbi.tv.playback

import android.content.Context
import android.net.ConnectivityManager
import android.os.Build
import android.util.Log
import org.json.JSONObject
import com.notdxbi.dxbi.tv.diagnostics.VeraCrashLog

/**
 * Vera (REV 92): device-local adaptive connection speed estimator for the phone app.
 *
 * Fed passively by VeraPlayback's wire-throughput measurements (VeraThroughput):
 * - Tracks an independent speed estimate per transport bucket ("wifi", "mobile data", "vpn", "ethernet"),
 *   persisted in SharedPreferences with a 24-hour TTL and reset immediately in-session whenever Android's
 *   active Network.networkHandle changes (e.g. switching Wi-Fi access points or reconnecting VPN).
 * - Asymmetric EWMA: healthy active-fill measurements recover quickly upward (alpha = 0.50) and drift gently
 *   downward (alpha = 0.30); confirmed bandwidth-bound stalls (0 < stallMbps < fileMbps * 0.90) drop sharply
 *   to min(old * 0.75, max(stallMbps, lineMbps)), never below min(old, lineMbps). Server drops / offline stalls
 *   (stallMbps == 0) are ignored, and so (REV 143) is a stall in a playback whose recent measurements (lineMbps:
 *   VeraLineWindow, its bursts on this network in the last minute) show the connection carried at least 0.90 x
 *   the file's rate: that was the host or a moment. (A host slow for that whole minute still counts: the
 *   playback can't tell it from the connection.) VeraPlayback writes one stall per buffering episode
 *   (VeraStallGate). All of it computes in whole tenths with the integer formulas proved in
 *   vera/proofs/NetBudgetSpec.lean (smartRule, sections 13-14) and is checked against it by VeraNetBudgetSpecTest.
 * - Exposes a safe bitrate budget with VBR headroom (0.70 on wifi/ethernet, 0.60 on vpn/mobile data) and a
 *   6 Mbit/s floor so one bad link never traps the viewer in 480p.
 *
 * VeraNetSpeedCore has no Android dependencies and is tested directly in Gradle JUnit (VeraNetSpeedTest.kt).
 */
internal object VeraNetSpeed {
    private const val PREFS = "vera-net-speed"
    private const val TAG = "VeraNetSpeed"
    private val core = VeraNetSpeedCore()
    private var loaded = false

    /** (REV 143) Speeds learned before the slow-host fix may be a slow host's: they're forgotten once, on first use. */
    private const val MODEL_KEY = "model"
    private const val MODEL = 143

    /**
     * (REV 143) The learner never stops a playback or a pick: anything it throws is logged (logcat, and the problem
     * log's "Connection speed learning failed" with the error's kind) and the call does nothing.
     */
    private inline fun <T> guarded(context: Context, what: String, fallback: T, block: () -> T): T = try {
        block()
    } catch (e: Exception) {
        failed(context, what, e)
        fallback
    }

    // (what failed and how, already in the problem log: once a run each, however often a broken store is asked)
    private val reported = HashSet<String>()

    private fun failed(context: Context, what: String, e: Exception) {
        Log.w(TAG, "$what failed (${e.javaClass.simpleName})")
        // (REV 143: the problem log keeps only kinds its rules know, VERA_LOG_ERRORS: any other is "UnknownError", deduplicated as one)
        val kind = veraNetErrorKind(e)
        if (reported.size < 32 && reported.add("$what|$kind")) {
            runCatching { VeraCrashLog.record(context, "player", "netError", kind) }
        }
    }

    @Synchronized
    private fun ensureLoaded(context: Context) {
        if (loaded) return
        loaded = true
        val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (prefs.getInt(MODEL_KEY, 0) < MODEL) {
            val had = VeraNetSpeedCore.BUCKETS.count { prefs.contains(it) }
            prefs.edit().clear().putInt(MODEL_KEY, MODEL).apply()
            core.clear()
            if (had > 0) {
                Log.i(TAG, "forgot $had learned speed(s) from before REV $MODEL (they may be a slow server's)")
                VeraCrashLog.record(context, "player", "netForgot", stats = mapOf("reason" to "after an update"))
            }
            return
        }
        val initial = linkedMapOf<String, VeraNetSample>()
        var unreadable = 0
        for (bucket in VeraNetSpeedCore.BUCKETS) {
            val raw = try { prefs.getString(bucket, null) } catch (_: ClassCastException) { unreadable++; null } ?: continue
            val parts = raw.split(",")
            val mbps = parts.getOrNull(0)?.toDoubleOrNull()?.takeIf { it.isFinite() }
            val atMs = parts.getOrNull(1)?.toLongOrNull()
            if (mbps != null && atMs != null && mbps > 0.0 && atMs > 0L) initial[bucket] = VeraNetSample(veraTenths(mbps), atMs)
            else unreadable++
        }
        core.load(initial)
        Log.i(TAG, "loaded " + if (initial.isEmpty()) "no learned speeds" else initial.entries.joinToString { "${it.key} ${it.value.mbps} Mbit/s" })
        if (unreadable > 0) {
            // (a saved speed that can't be read is dropped, so the next measurement starts that network again)
            Log.w(TAG, "dropped $unreadable unreadable saved speed(s)")
            prefs.edit().apply { VeraNetSpeedCore.BUCKETS.filter { it !in initial }.forEach { remove(it) } }.apply()
            VeraCrashLog.record(context, "player", "netForgot", stats = mapOf("reason" to "unreadable"))
        }
    }

    private fun saveBucket(context: Context, bucket: String, sample: VeraNetSample?) {
        val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val ed = prefs.edit()
        if (sample == null) ed.remove(bucket)
        else ed.putString(bucket, "${sample.mbps},${sample.atMs}")
        ed.apply()
    }

    /** Current active transport bucket and Android network handle (API 23+). */
    fun currentNetwork(context: Context): Pair<String, Long?> {
        val cm = context.getSystemService(ConnectivityManager::class.java) ?: return "other" to null
        val net = cm.activeNetwork ?: return "no network" to null
        val caps = cm.getNetworkCapabilities(net)
        val bucket = veraNetworkKind(caps)
        val handle = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) net.networkHandle else null
        return bucket to handle
    }

    @Synchronized
    fun recordHealthy(context: Context, bucket: String, handle: Long?, downMbps: Double) = guarded(context, "recordHealthy", Unit) {
        ensureLoaded(context)
        val now = System.currentTimeMillis()
        val before = core.sample(bucket)
        if (core.recordHealthy(bucket, handle, downMbps, now)) {
            val after = core.sample(bucket)
            saveBucket(context, bucket, after)
            Log.i(TAG, "healthy $bucket at ${"%.1f".format(java.util.Locale.ROOT, downMbps)} Mbit/s: " +
                "${before?.mbps ?: "nothing"} → ${after?.mbps} Mbit/s (limit ${after?.let { core.capFor(bucket, it.tenths) }} Mbit/s)")
        } else Log.d(TAG, "healthy $bucket at $downMbps Mbit/s not kept")
    }

    /** (REV 144, fix 3) A file at [fileMbps] played two minutes here with no stall: the network carries it (core.recordPlayed). */
    @Synchronized
    fun recordPlayed(context: Context, bucket: String, handle: Long?, fileMbps: Double) = guarded(context, "recordPlayed", Unit) {
        ensureLoaded(context)
        val now = System.currentTimeMillis()
        val before = core.sample(bucket)
        if (core.recordPlayed(bucket, handle, fileMbps, now)) {
            val after = core.sample(bucket)
            saveBucket(context, bucket, after)
            Log.i(TAG, "played $bucket smoothly at ${"%.1f".format(java.util.Locale.ROOT, fileMbps)} Mbit/s: " +
                "${before?.mbps ?: "nothing"} → ${after?.mbps} Mbit/s (limit ${after?.let { core.capFor(bucket, it.tenths) }} Mbit/s)")
        } else Log.d(TAG, "played $bucket at $fileMbps Mbit/s not kept")
    }

    /**
     * A stall the playback saw: what the learner made of it (NetBudgetSpec.lean's smartRule). Written only when it
     * [VeraStallVerdict.COUNTS]; one that lowered the network's limit goes to the problem log ("Connection limit lowered").
     */
    @Synchronized
    fun recordStall(context: Context, bucket: String, handle: Long?, stallMbps: Double, fileMbps: Double, lineMbps: Double?): VeraStallVerdict =
        guarded(context, "recordStall", VeraStallVerdict.INVALID) {
            ensureLoaded(context)
            val now = System.currentTimeMillis()
            val before = core.sample(bucket)
            val verdict = VeraNetSpeedCore.verdict(bucket, stallMbps, fileMbps, lineMbps)
            val wrote = core.recordStall(bucket, handle, stallMbps, fileMbps, now, lineMbps)
            val f1 = { v: Double? -> v?.let { "%.1f".format(java.util.Locale.ROOT, it) } ?: "none" }
            val said = "stall on $bucket at ${f1(stallMbps)} Mbit/s, file ${f1(fileMbps)}, measured ${f1(lineMbps)}"
            if (!wrote) {
                Log.i(TAG, "$said: not counted (${verdict.word})")
                return@guarded if (verdict == VeraStallVerdict.COUNTS) VeraStallVerdict.INVALID else verdict
            }
            // (the learner has taken it: whatever saving or logging it does next, the answer is COUNTS, so the
            // playback's gate closes and this stall is never written twice)
            try {
                val after = core.sample(bucket)
                saveBucket(context, bucket, after)
                val capWas = before?.let { core.capFor(bucket, it.tenths) }
                val cap = after?.let { core.capFor(bucket, it.tenths) }
                Log.i(TAG, "$said: counted, ${before?.mbps ?: "nothing"} → ${after?.mbps} Mbit/s (limit ${capWas ?: "none"} → $cap Mbit/s)")
                if (cap != null && (capWas == null || cap < capWas)) {
                    val stats = mutableMapOf<String, Any>("network" to bucket, "cap" to Math.round(cap * 10).toInt(),
                        "stallMbps" to Math.round(stallMbps).toInt().coerceIn(0, 2000))
                    if (capWas != null) stats["capWas"] = Math.round(capWas * 10).toInt()
                    lineMbps?.takeIf { it.isFinite() && it > 0.0 }?.let { stats["lineMbps"] = Math.round(it).toInt().coerceIn(0, 2000) }
                    VeraCrashLog.record(context, "player", "netLowered", stats = stats)
                }
            } catch (e: Exception) {
                failed(context, "recordStall (after counting)", e)
            }
            VeraStallVerdict.COUNTS
        }

    /** Settings → Streams → Forget learned speeds: start fresh on every network (NetBudgetSpec.lean's forget). */
    @Synchronized
    fun forget(context: Context) = guarded(context, "forget", Unit) {
        ensureLoaded(context)
        val had = VeraNetSpeedCore.BUCKETS.count { core.sample(it) != null }
        core.clear()
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().putInt(MODEL_KEY, MODEL).apply()
        Log.i(TAG, "forgot $had learned speed(s) (Settings)")
        VeraCrashLog.record(context, "player", "netForgot", stats = mapOf("reason" to "from Settings"))
    }

    /**
     * The budget the next pick would get on the current network, for Settings to show (null: none learned, or
     * nothing to go on). Read only: unlike the pick's own read, it never drops an estimate (NetBudgetSpec.lean's peek).
     */
    @Synchronized
    fun peek(context: Context): VeraNetBudget? = guarded(context, "peek", null) {
        ensureLoaded(context)
        val (bucket, handle) = currentNetwork(context)
        core.peek(bucket, handle, System.currentTimeMillis())
    }

    /** What was measured on [bucket] itself, for the loading screen's offers: [VeraNetSpeedCore.peekRaw] */
    @Synchronized
    fun peekRawFor(context: Context, bucket: String, handle: Long?): VeraRawNetSpeed? = guarded(context, "peekRawFor", null) {
        ensureLoaded(context)
        core.peekRaw(bucket, handle, System.currentTimeMillis())
    }

    /** The next pick's budget (prefs.js veraPick.adaptiveCap through the bridge's veraNetBudget) */
    @Synchronized
    fun budgetJson(context: Context): String = guarded(context, "budget", "{}") {
        ensureLoaded(context)
        val (bucket, handle) = currentNetwork(context)
        val before = core.sample(bucket)
        val b = core.budget(bucket, handle, System.currentTimeMillis())
        // (why there's none: a new network, a day-old speed, or nothing learned here yet)
        if (b == null) {
            Log.d(TAG, "budget for $bucket: none (" + when {
                before == null -> "nothing learned"
                core.sample(bucket) == null && handle != null -> "network changed or a day old: forgotten"
                else -> "not a network it learns"
            } + ")")
            return@guarded "{}"
        }
        Log.d(TAG, "budget for $bucket: limit ${b.cap} Mbit/s (about ${b.mbps} Mbit/s)")
        JSONObject()
            .put("cap", b.cap)
            .put("bucket", b.bucket)
            .put("mbps", b.mbps)
            .toString()
    }
}

/** A stored estimate in whole tenths of a Mbit/s, and when it was measured */
internal data class VeraNetSample(val tenths: Long, val atMs: Long) {
    val mbps: Double get() = tenths / 10.0
}

/**
 * The lowest limit the two allow together (NetBudgetSpec.lean's effectiveCap; REV 144: no longer what the picker applies
 * as a hard limit, which is Biggest stream to pick alone, prefs.js veraPick.cap(); the network's is veraPick.net(), soft):
 * [manual] "Biggest stream to pick" (0 = no limit), the switch, and the network's budget (null = none). 0 = no limit.
 */
internal fun veraEffectiveCap(manual: Double, adaptiveOn: Boolean, budgetCap: Double?): Double {
    val m = if (manual > 0.0) manual else 0.0
    val a = if (adaptiveOn && budgetCap != null && budgetCap > 0.0) budgetCap else 0.0
    return if (m > 0.0 && a > 0.0) minOf(m, a) else if (m > 0.0) m else a
}

internal data class VeraNetBudget(val cap: Double, val bucket: String, val mbps: Double)

/**
 * A measured speed, for the loading screen's offers (PreparedSwitchSpec.lean). [sameHandleInSession]: it was measured since the
 * app started, on this very Wi-Fi or cable. Not said of mobile data or a VPN: those stay "the same network" from one place to another
 */
internal data class VeraRawNetSpeed(val mbps: Double, val ageMs: Long, val sameHandleInSession: Boolean)

/** A network's name in a sentence */
private fun veraNetworkName(bucket: String) = when (bucket) {
    "wifi" -> "Wi-Fi"
    "vpn" -> "VPN"
    else -> bucket
}

/** 15.0 → "15", 10.5 → "10.5" */
private fun veraMbit(v: Double) = if (v % 1.0 == 0.0) v.toLong().toString() else "%.1f".format(java.util.Locale.ROOT, v)

/**
 * The faint line under Adapt to connection speed: what it learned on the current network and what that does (REV 144:
 * puts the files it carries first among one resolution, veraPick.net(); none under Biggest stream to pick).
 */
internal fun veraLimitNote(key: String, manual: Double, adaptiveOn: Boolean, budget: VeraNetBudget?): String? {
    // (REV 144, fix 3: the network's limit no longer lowers Biggest stream to pick: it only puts the lighter files of one
    // quality first, PickerSpec.lean's netTier, so Biggest stream to pick has no "Now N" note any more)
    return when (key) {
        "veraMaxRate" -> null
        "veraAdaptiveRate" -> if (!adaptiveOn) null else if (budget == null) "Nothing learned on this network yet"
            else if (manual > 0.0 && budget.cap >= manual) "${veraNetworkName(budget.bucket)}: about ${veraMbit(budget.mbps)} Mbit/s, carries anything up to Biggest stream to pick"
            else "${veraNetworkName(budget.bucket)}: about ${veraMbit(budget.mbps)} Mbit/s, so files up to ${veraMbit(budget.cap)} come first at each quality"
        else -> null
    }
}

/** A measured speed in whole tenths of a Mbit/s, the unit NetBudgetSpec.lean (and the learner) computes in. */
internal fun veraTenths(mbps: Double): Long = Math.round(mbps.coerceIn(-1.0e9, 1.0e9) * 10.0)

/** `kotlin.math.round(x / d)` on whole numbers: to the nearest, ties to even (NetBudgetSpec.lean's roundDiv). */
internal fun veraRoundDiv(x: Long, d: Long): Long {
    val q = x / d
    val r = x % d
    return if (2 * r > d || (2 * r == d && q % 2 == 1L)) q + 1 else q
}

/**
 * The learner, in whole tenths of a Mbit/s with NetBudgetSpec.lean's own integer formulas (REV 143), so it agrees
 * with the proved model on every input, rounding ties and exact threshold ratios included.
 */
internal class VeraNetSpeedCore {
    private val samples = LinkedHashMap<String, VeraNetSample>()
    private val lastHandle = HashMap<String, Long>()
    /** The network each speed was last measured on, in this run ([lastHandle] is also set by only asking for a budget) */
    private val measuredOn = HashMap<String, Long>()

    fun load(initial: Map<String, VeraNetSample>) {
        samples.clear()
        for ((k, v) in initial) {
            if (k in BUCKETS && v.tenths > 0L && v.atMs > 0L) samples[k] = VeraNetSample(clampV(v.tenths), v.atMs)
        }
    }

    fun sample(bucket: String): VeraNetSample? = samples[bucket]

    /** Every sample and every remembered network handle gone (NetBudgetSpec.lean's forget = St.empty) */
    fun clear() {
        samples.clear()
        lastHandle.clear()
        measuredOn.clear()
    }

    /** NetBudgetSpec.lean's `healthy` */
    fun recordHealthy(bucket: String, handle: Long?, downMbps: Double, nowMs: Long): Boolean {
        if (bucket !in BUCKETS || !downMbps.isFinite()) return false
        val m = veraTenths(downMbps)
        if (m <= 0L) return false
        val measured = clampV(m)
        checkHandleReset(bucket, handle)
        val prior = freshSample(bucket, nowMs)
        val next = if (prior == null) measured else ewma(prior.tenths, measured)
        keep(bucket, handle, next, nowMs)
        return true
    }

    private fun keep(bucket: String, handle: Long?, tenths: Long, nowMs: Long) {
        samples[bucket] = VeraNetSample(tenths, nowMs)
        if (handle != null) measuredOn[bucket] = handle else measuredOn.remove(bucket)
    }

    /**
     * (REV 144, fix 3) NetBudgetSpec.lean's `played`: a file at [fileMbps] played two minutes on [bucket] with no stall,
     * so the network carries it. The estimate rises to at least what makes the limit allow it (playedNeed: the file's
     * rate over the headroom, rounded up), never falls, and is dated now (played_proves, played_never_lowers).
     */
    fun recordPlayed(bucket: String, handle: Long?, fileMbps: Double, nowMs: Long): Boolean {
        if (bucket !in BUCKETS || !fileMbps.isFinite()) return false
        val fl = veraTenths(fileMbps)
        if (fl <= 0L) return false
        val headroom = if (bucket == "wifi" || bucket == "ethernet") HEADROOM_FIXED else HEADROOM_MOBILE
        val need = clampV((fl * 100 + headroom - 1) / headroom)
        checkHandleReset(bucket, handle)
        val prior = freshSample(bucket, nowMs)
        keep(bucket, handle, if (prior == null) need else maxOf(prior.tenths, need), nowMs)
        return true
    }

    /** The budget a stored estimate gives on [bucket] (NetBudgetSpec.lean's capOf), in Mbit/s */
    fun capFor(bucket: String, tenths: Long): Double = budgetOf(bucket, VeraNetSample(tenths, 0L)).cap

    /**
     * NetBudgetSpec.lean's `stall` with `smartRule`. [lineMbps]: the playback's measured connection speed with the
     * stall (VeraLineWindow: its bursts on this network in the last minute), null when there were none; then this is
     * exactly the documented rule (smart_refines_doc_without_line).
     */
    fun recordStall(bucket: String, handle: Long?, stallMbps: Double, fileMbps: Double, nowMs: Long, lineMbps: Double? = null): Boolean {
        if (verdict(bucket, stallMbps, fileMbps, lineMbps) != VeraStallVerdict.COUNTS) return false
        val st = veraTenths(stallMbps)
        val line = lineMbps?.takeIf { it.isFinite() && it > 0.0 }?.let { veraTenths(it) }
        // ...a stall that counts sinks toward the connection's measured speed, not its worst seconds (target)
        val target = clampV(maxOf(st, line ?: 0L))
        checkHandleReset(bucket, handle)
        val prior = freshSample(bucket, nowMs)
        val next = if (prior == null) target else {
            // ...and never below the lower of the prior estimate and that measured speed (floor)
            val floor = if (line == null) 0L else minOf(prior.tenths, clampV(line))
            maxOf(drop(prior.tenths, target), floor)
        }
        keep(bucket, handle, next, nowMs)
        return true
    }

    /** NetBudgetSpec.lean's `query`: the next pick's budget. A changed handle drops the bucket's sample. */
    fun budget(bucket: String, handle: Long?, nowMs: Long): VeraNetBudget? {
        if (bucket !in BUCKETS) return null
        if (handle != null) {
            val prev = lastHandle[bucket]
            if (prev != null && prev != handle) {
                // Active AP or VPN interface changed in-session: drop stale estimate until measured again
                samples.remove(bucket)
                lastHandle[bucket] = handle
                return null
            }
            lastHandle[bucket] = handle
        }
        val s = freshSample(bucket, nowMs) ?: return null
        return budgetOf(bucket, s)
    }

    /** What [budget] would give, changing nothing (Settings reads this: NetBudgetSpec.lean's `peek`). */
    fun peek(bucket: String, handle: Long?, nowMs: Long): VeraNetBudget? {
        if (bucket !in BUCKETS) return null
        if (handle != null) {
            val prev = lastHandle[bucket]
            if (prev != null && prev != handle) return null
        }
        val s = samples[bucket] ?: return null
        if (stale(s, nowMs)) return null
        return budgetOf(bucket, s)
    }

    /** The estimate itself, without the budget's 6 Mbit/s floor; changes nothing. */
    fun peekRaw(bucket: String, handle: Long?, nowMs: Long): VeraRawNetSpeed? {
        if (bucket !in BUCKETS) return null
        val prev = lastHandle[bucket]
        if (handle != null && prev != null && prev != handle) return null
        val s = samples[bucket] ?: return null
        if (stale(s, nowMs)) return null
        val here = handle != null && measuredOn[bucket] == handle && (bucket == "wifi" || bucket == "ethernet")
        return VeraRawNetSpeed(mbps = s.mbps, ageMs = (nowMs - s.atMs).coerceAtLeast(0L), sameHandleInSession = here)
    }

    private fun budgetOf(bucket: String, s: VeraNetSample): VeraNetBudget {
        val headroom = if (bucket == "wifi" || bucket == "ethernet") HEADROOM_FIXED else HEADROOM_MOBILE
        val cap = veraRoundDiv(maxOf(FLOOR_TENTHS * 100, s.tenths * headroom), 100)
        return VeraNetBudget(cap = cap / 10.0, bucket = bucket, mbps = s.mbps)
    }

    private fun checkHandleReset(bucket: String, handle: Long?) {
        if (handle == null) return
        val prev = lastHandle[bucket]
        if (prev != null && prev != handle) samples.remove(bucket)
        lastHandle[bucket] = handle
    }

    private fun stale(s: VeraNetSample, nowMs: Long) = nowMs - s.atMs > DECAY_MS || nowMs < s.atMs - CLOCK_SKEW_MS

    private fun freshSample(bucket: String, nowMs: Long): VeraNetSample? {
        val s = samples[bucket] ?: return null
        if (stale(s, nowMs)) {
            samples.remove(bucket)
            return null
        }
        return s
    }

    companion object {
        val BUCKETS = setOf("wifi", "mobile data", "vpn", "ethernet")
        // Percent: EWMA up 0.50 / down 0.30, a counted stall at most 0.75 x the prior, headroom 0.70 / 0.60
        const val ALPHA_UP = 5L
        const val ALPHA_DOWN = 3L
        const val STALL_DROP = 75L
        const val HEADROOM_FIXED = 70L
        const val HEADROOM_MOBILE = 60L
        // Tenths of a Mbit/s: the 6 Mbit/s budget floor, estimates kept within 1..2000 Mbit/s
        const val FLOOR_TENTHS = 60L
        const val MIN_TENTHS = 10L
        const val MAX_TENTHS = 20000L
        const val DECAY_MS = 24L * 60 * 60 * 1000
        const val CLOCK_SKEW_MS = 5L * 60 * 1000

        /**
         * Whether a stall counts (NetBudgetSpec.lean's goalCounts, in whole tenths), and if not why: silent server
         * drops / offline (stall 0), the wire kept up with the file (docCounts), or (REV 143) the connection was
         * measured carrying the file, so the host or a moment stalled, not the connection (lineCarries).
         */
        fun verdict(bucket: String, stallMbps: Double, fileMbps: Double, lineMbps: Double?): VeraStallVerdict {
            if (bucket !in BUCKETS) return VeraStallVerdict.NO_NETWORK
            if (!stallMbps.isFinite() || !fileMbps.isFinite()) return VeraStallVerdict.INVALID
            val st = veraTenths(stallMbps)
            val fl = veraTenths(fileMbps)
            if (fl <= 0L) return VeraStallVerdict.INVALID
            if (st <= 0L) return VeraStallVerdict.SILENT
            if (st * 10 >= fl * 9) return VeraStallVerdict.KEPT_UP
            val line = lineMbps?.takeIf { it.isFinite() && it > 0.0 }?.let { veraTenths(it) }
            if (line != null && fl * 9 <= line * 10) return VeraStallVerdict.LINE_CARRIED
            return VeraStallVerdict.COUNTS
        }

        /** VeraPlayback's own check before it asks: a stall below 0.90 x the file, in the learner's whole tenths (docCounts) */
        fun belowFile(stallMbps: Double, fileMbps: Double): Boolean {
            if (!stallMbps.isFinite() || !fileMbps.isFinite()) return false
            val st = veraTenths(stallMbps)
            val fl = veraTenths(fileMbps)
            return st > 0L && fl > 0L && st * 10 < fl * 9
        }

        /** clampV */
        fun clampV(v: Long): Long = maxOf(MIN_TENTHS, minOf(MAX_TENTHS, v))

        /** ewma: up with alpha 0.50, down with 0.30, rounded to a tenth */
        fun ewma(p: Long, m: Long): Long =
            veraRoundDiv(if (m > p) p * 10 + ALPHA_UP * (m - p) else p * 10 - ALPHA_DOWN * (p - m), 10)

        /** drop: min(prior x 0.75, toward), at least 1 Mbit/s, rounded to a tenth */
        fun drop(p: Long, m: Long): Long = veraRoundDiv(maxOf(MIN_TENTHS * 100, minOf(p * STALL_DROP, m * 100)), 100)
    }
}

/** What the learner made of a stall (VeraNetSpeedCore.verdict) */
internal enum class VeraStallVerdict(val word: String) {
    COUNTS("counted against the network"),
    SILENT("the server sent nothing: not the connection"),
    KEPT_UP("the wire kept up with the file"),
    LINE_CARRIED("the connection was measured carrying the file: the server's"),
    NO_NETWORK("not a network it learns"),
    INVALID("nothing to judge"),
}

/** (REV 143) The kinds of learner failure the problem log keeps (each is in log-redact.js's VERA_LOG_ERRORS); any other is "UnknownError" */
internal val VERA_NET_ERROR_KINDS = setOf("IllegalStateException", "IllegalArgumentException", "NullPointerException",
    "ClassCastException", "NumberFormatException", "JSONException", "SecurityException", "RuntimeException",
    "IndexOutOfBoundsException", "ConcurrentModificationException", "UnsupportedOperationException", "NoSuchElementException")

internal fun veraNetErrorKind(e: Throwable): String = e.javaClass.simpleName.takeIf { it in VERA_NET_ERROR_KINDS } ?: "UnknownError"
