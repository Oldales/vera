package com.notdxbi.dxbi.tv.playback

import kotlin.math.abs
import kotlin.math.ceil

enum class SeekPreviewMode { IDLE, DRAG }

/** Current playback, network, and device conditions governing whether C2 may fetch or decode frames. */
data class SeekPreviewEnv(
    val enabled: Boolean,
    /** Not in the background, and not the small window */
    val onScreen: Boolean,
    val wifiOrEthernet: Boolean,
    val metered: Boolean,
    val vpn: Boolean,
    val speedMbps: Double?,
    val hadBandwidthStall: Boolean,
    val lowRam: Boolean,
    val maxHeapBytes: Long,
    val cpuCores: Int,
    val streaming: Boolean,
    val localFile: Boolean,
    val videoBuffering: Boolean,
    val borrowPriming: Boolean,
    val borrowStarving: Boolean,
    val bufferedMs: Long,
    val paceLeft: Long,
)

/** Facts known about a candidate preview copy (or the playing video itself). */
data class SeekPreviewDonor(
    val durationMs: Long,
    val hasCopyMap: Boolean = false,
    val res: Int,
    val rateMbps: Double,
    val eightBitSdr: Boolean,
    val codecSupported: Boolean,
    val ready: Boolean = true,
    val offTitle: Boolean = false,
    val clip: Boolean = false,
    val cam: Boolean = false,
    val adultAllowed: Boolean = true,
)

/**
 * Pure rules for zero-server seek previews on the Android phone player.
 * Mirrors and is proved by `vera/proofs/SeekPreviewSpec.lean`.
 */
object SeekPreviewRules {
    const val ONE_REQ = BorrowPace.ONE
    const val FULL_BUCKET = BorrowPace.FULL
    const val AUDIO_RESERVE = BorrowPace.RESERVE
    /** Near-finger drag requests pause once the host bucket drops below 40/150 (preserving 40 for Borrow Audio). */
    const val DRAG_FLOOR = 40L * ONE_REQ
    /** Idle coarse anchor requests only run while the host bucket has >= 80/150 left. */
    const val IDLE_FLOOR = 80L * ONE_REQ
    const val IDLE_BUFFER_MS = 30_000L

    const val SLOT_SEC = 10
    const val SLOT_MS = SLOT_SEC * 1_000L
    /** Idle coarse anchors: 1 picture every 60 s (6 slots). */
    const val COARSE_STEP_SLOTS = 6
    const val DRAG_WINDOW_RADIUS = 4
    const val MAX_DRAG_BATCH = 9
    const val MAX_IDLE_BATCH = 16
    /** While decoding a slot, fall back to the nearest cached frame within ±30 s (3 slots). */
    const val NEAREST_FALLBACK_SLOTS = 3

    const val MAX_RES = 720
    const val MAX_RATE_MBPS = 5.0
    const val MIN_SPEED_MBPS = 15.0
    const val MAX_OPEN_STEPS = 12
    const val MIN_HEAP_BYTES = 256L * 1024 * 1024
    const val MIN_CORES = 4

    const val THUMB_WIDTH = 320
    const val MAX_RAM_BYTES = 8L * 1024 * 1024
    const val MAX_DISK_BYTES = 24L * 1024 * 1024

    const val ADAPTIVE_W_START_480 = 48 * 1024
    const val ADAPTIVE_W_START_720 = 80 * 1024
    const val ADAPTIVE_W_MIN = 24 * 1024
    const val ADAPTIVE_W_MAX = 128 * 1024
    const val MOST_FRAME_BYTES = 1024 * 1024
    /** What one request asks for at most: it's all in memory at once, twice for a moment */
    const val MOST_BATCH_BYTES = 4 * 1024 * 1024
    /** The empty tile makes way for the plain time after this long */
    const val MOST_WAIT_MS = 2_000L
    /** This many pictures that couldn't be read, and none that could: this copy won't do */
    const val MOST_FAILED = 6

    const val PORTRAIT_CARD_W = 160f
    const val PORTRAIT_CARD_H = 90f
    const val LANDSCAPE_CARD_W = 192f
    const val LANDSCAPE_CARD_H = 108f
    const val MIN_ASPECT = 4f / 3f
    const val MAX_ASPECT = 2.39f

    fun floorFor(mode: SeekPreviewMode): Long = when (mode) {
        SeekPreviewMode.IDLE -> IDLE_FLOOR
        SeekPreviewMode.DRAG -> DRAG_FLOOR
    }

    fun maySpendPace(mode: SeekPreviewMode, paceLeft: Long): Boolean = paceLeft >= floorFor(mode)

    fun envBlockReason(env: SeekPreviewEnv): String? {
        if (!env.enabled) return "setting off"
        if (!env.onScreen) return "not on screen"
        if (!env.wifiOrEthernet) return "not wifi/ethernet"
        if (env.metered) return "metered"
        if (env.vpn) return "vpn"
        if (env.speedMbps != null && (!env.speedMbps.isFinite() || env.speedMbps < MIN_SPEED_MBPS)) return "slow line (${env.speedMbps})"
        if (env.hadBandwidthStall) return "bandwidth stall"
        if (env.lowRam) return "low ram"
        if (env.maxHeapBytes < MIN_HEAP_BYTES) return "small heap (${env.maxHeapBytes / (1024 * 1024)} MB)"
        if (env.cpuCores < MIN_CORES) return "few cores (${env.cpuCores})"
        if (!env.streaming) return "not streaming"
        if (env.localFile) return "local file"
        if (env.videoBuffering) return "video buffering"
        if (env.borrowPriming || env.borrowStarving) return "borrow busy"
        return null
    }

    fun envAllowed(env: SeekPreviewEnv): Boolean = envBlockReason(env) == null

    fun donorEligible(videoMs: Long, donor: SeekPreviewDonor): Boolean =
        (BorrowRules.sameLength(videoMs, donor.durationMs) || donor.hasCopyMap) &&
            donor.res in 1..MAX_RES &&
            donor.rateMbps.isFinite() && donor.rateMbps > 0.0 && donor.rateMbps <= MAX_RATE_MBPS &&
            donor.eightBitSdr &&
            donor.codecSupported &&
            donor.ready &&
            !donor.offTitle &&
            !donor.clip &&
            !donor.cam &&
            donor.adultAllowed

    fun canFetch(mode: SeekPreviewMode, env: SeekPreviewEnv, videoMs: Long, donor: SeekPreviewDonor): Boolean =
        envAllowed(env) &&
            donorEligible(videoMs, donor) &&
            maySpendPace(mode, env.paceLeft) &&
            (mode == SeekPreviewMode.DRAG || env.bufferedMs >= IDLE_BUFFER_MS)

    /** Pictures of an 18+ title stay in memory. [cleared]: the saved ones were deleted since this player opened. */
    fun mayWriteDisk(adult: Boolean, stillAllowed: Boolean, viewerKnown: Boolean, cleared: Boolean): Boolean =
        !adult && stillAllowed && viewerKnown && !cleared

    /** The empty tile: only while a picture of this drag is on its way, and not for long */
    fun mayWait(coming: Boolean, waitedMs: Long): Boolean = coming && waitedMs < MOST_WAIT_MS

    fun totalSlots(durationMs: Long): Int =
        if (durationMs <= 0L) 0 else ((durationMs + SLOT_MS - 1L) / SLOT_MS).toInt().coerceAtLeast(1)

    fun slotOfMs(positionMs: Long, totalSlots: Int): Int {
        if (totalSlots <= 0) return 0
        val raw = ((positionMs.coerceAtLeast(0L) + SLOT_MS / 2L) / SLOT_MS).toInt()
        return raw.coerceIn(0, totalSlots - 1)
    }

    fun slotTimeMs(slot: Int): Long = slot.coerceAtLeast(0).toLong() * SLOT_MS

    /**
     * Picks up to [maxCount] uncached slots closest to [targetSlot] within ±[radius] slots
     * (ties prefer lower slot index, matching `SeekPreviewSpec.closer`).
     */
    fun nextDragBatch(
        targetSlot: Int,
        totalSlots: Int,
        cachedSlots: Set<Int>,
        maxCount: Int = MAX_DRAG_BATCH,
        radius: Int = DRAG_WINDOW_RADIUS,
    ): List<Int> {
        if (totalSlots <= 0 || maxCount <= 0) return emptyList()
        val center = targetSlot.coerceIn(0, totalSlots - 1)
        val lo = (center - radius).coerceAtLeast(0)
        val hi = (center + radius).coerceAtMost(totalSlots - 1)
        return (lo..hi)
            .filter { it !in cachedSlots }
            .sortedWith(compareBy({ abs(it - center) }, { it }))
            .take(maxCount)
    }

    /**
     * Whether a drag asks for [batch] now. With the finger's own picture there, a few more at the edge can wait: one request for
     * every ten seconds the finger moves would empty the host's allowance in one drag.
     */
    fun worthAsking(targetSlot: Int, batch: List<Int>): Boolean = targetSlot in batch || batch.size >= DRAG_WINDOW_RADIUS

    /** Picks up to [maxCount] uncached coarse 60 s anchor slots across the whole film. */
    fun nextIdleBatch(
        totalSlots: Int,
        cachedSlots: Set<Int>,
        maxCount: Int = MAX_IDLE_BATCH,
        stepSlots: Int = COARSE_STEP_SLOTS,
    ): List<Int> {
        if (totalSlots <= 0 || maxCount <= 0 || stepSlots <= 0) return emptyList()
        val out = ArrayList<Int>(maxCount)
        var s = 0
        while (s < totalSlots && out.size < maxCount) {
            if (s !in cachedSlots) out += s
            s += stepSlots
        }
        return out
    }

    /** Nearest cached slot within ±[maxDistance] slots (±30 s by default), else null. */
    fun nearestCached(targetSlot: Int, cachedSlots: Set<Int>, maxDistance: Int = NEAREST_FALLBACK_SLOTS): Int? =
        cachedSlots
            .filter { abs(it - targetSlot) <= maxDistance }
            .minWithOrNull(compareBy({ abs(it - targetSlot) }, { it }))

    /** Adaptive MKV read window: clamp(roundUp8K(p90 * 1.15), 24 KB, 128 KB). */
    fun adaptiveWindow(seenSizes: List<Int>, is720p: Boolean): Int {
        if (seenSizes.isEmpty()) return if (is720p) ADAPTIVE_W_START_720 else ADAPTIVE_W_START_480
        val sorted = seenSizes.filter { it > 0 }.sorted()
        if (sorted.isEmpty()) return if (is720p) ADAPTIVE_W_START_720 else ADAPTIVE_W_START_480
        val p90Idx = ((sorted.size - 1) * 9 + 5) / 10
        val p90 = sorted[p90Idx.coerceIn(0, sorted.lastIndex)]
        val target = ceil(p90 * 1.15).toInt()
        val rounded8k = ((target + 8191) / 8192) * 8192
        return rounded8k.coerceIn(ADAPTIVE_W_MIN, ADAPTIVE_W_MAX)
    }

    /** Software-only codec name check for API 24–28 (`MediaCodecInfo.isSoftwareOnly` requires API 29). */
    fun isSoftwareCodecName(name: String): Boolean {
        val lower = name.lowercase(java.util.Locale.ROOT)
        return lower.startsWith("omx.google.") || lower.startsWith("c2.android.")
    }

    /** Rejects HDR PQ (16), ST 428 (17), HLG (18), and BT.2020 primaries (9). */
    fun isEightBitSdrColour(colourPrimaries: Int?, transferCharacteristics: Int?): Boolean {
        if (transferCharacteristics == 16 || transferCharacteristics == 17 || transferCharacteristics == 18) return false
        if (colourPrimaries == 9) return false
        return true
    }

    fun isEightBitSdrAvc(
        profileIdc: Int,
        bitDepthLumaMinus8: Int,
        bitDepthChromaMinus8: Int,
        colourPrimaries: Int? = null,
        transferCharacteristics: Int? = null,
    ): Boolean {
        val profileOk = profileIdc == 66 || profileIdc == 77 || profileIdc == 100
        return profileOk && bitDepthLumaMinus8 == 0 && bitDepthChromaMinus8 == 0 &&
            isEightBitSdrColour(colourPrimaries, transferCharacteristics)
    }

    fun isEightBitSdrHevc(
        generalProfileIdc: Int,
        bitDepthLumaMinus8: Int,
        bitDepthChromaMinus8: Int,
        colourPrimaries: Int? = null,
        transferCharacteristics: Int? = null,
    ): Boolean {
        val profileOk = generalProfileIdc == 1
        return profileOk && bitDepthLumaMinus8 == 0 && bitDepthChromaMinus8 == 0 &&
            isEightBitSdrColour(colourPrimaries, transferCharacteristics)
    }

    /** A picture's size in memory: [THUMB_WIDTH] on its longer side */
    fun pictureSize(aspect: Float): Pair<Int, Int> =
        if (aspect >= 1f) THUMB_WIDTH to (THUMB_WIDTH / aspect).toInt().coerceAtLeast(16)
        else (THUMB_WIDTH * aspect).toInt().coerceAtLeast(16) to THUMB_WIDTH

    /** Preview card size in dp matching video aspect clamped to 4:3..2.39:1, smaller where the window has no room for it. */
    fun cardSizeDp(aspect: Float, sideways: Boolean, mostW: Float = Float.MAX_VALUE, mostH: Float = Float.MAX_VALUE): Pair<Float, Float> {
        val safe = (if (aspect.isFinite() && aspect > 0f) aspect else 16f / 9f).coerceIn(MIN_ASPECT, MAX_ASPECT)
        val baseH = if (sideways) LANDSCAPE_CARD_H else PORTRAIT_CARD_H
        val baseW = if (sideways) LANDSCAPE_CARD_W else PORTRAIT_CARD_W
        val w = minOf(baseH * safe, baseW * 1.18f, mostW.coerceAtLeast(1f), mostH.coerceAtLeast(1f) * safe)
        return w to w / safe
    }

    /** Horizontal clamping inside the seek bar width (0..containerW - cardW). */
    fun cardLeftDp(containerW: Float, fraction: Float, cardW: Float): Float {
        if (cardW >= containerW) return 0f
        val center = containerW * fraction.coerceIn(0f, 1f)
        return (center - cardW / 2f).coerceIn(0f, (containerW - cardW).coerceAtLeast(0f))
    }

    /** Computes which disk cache entries to evict (oldest lastModified first) to stay within [maxBytes]. */
    fun evictPlan(entries: List<Pair<String, Pair<Long, Long>>>, maxBytes: Long): List<String> {
        // entries: (path, (sizeBytes, lastModifiedMs))
        var total = entries.sumOf { it.second.first }
        if (total <= maxBytes) return emptyList()
        val drop = ArrayList<String>()
        for ((path, meta) in entries.sortedBy { it.second.second }) {
            if (total <= maxBytes) break
            drop += path
            total -= meta.first
        }
        return drop
    }
}
