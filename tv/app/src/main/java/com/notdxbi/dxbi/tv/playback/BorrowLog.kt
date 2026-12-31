package com.notdxbi.dxbi.tv.playback

import android.util.Log
import java.util.Locale

/**
 * Local device-only diagnostic log for borrowed audio opens and failovers.
 * Numbers, booleans, and fixed words only: never URLs, redirect targets, headers, tokens, or viewer names.
 * Never uploaded or synced.
 */
internal object BorrowLog {
    const val TAG = "VeraBorrow"
    private const val MAX_RECORDS = 30
    private val ring = ArrayDeque<String>(MAX_RECORDS)

    data class Entry(
        val lang: String,
        val copiesOffered: Int,
        val opened: Int,
        val refusedOver1Rps: Int,
        val allRefusedFallback: Boolean,
        val winnerContainer: String,
        val winnerHostSameAsVideo: Boolean,
        val winnerTracks: Int,
        val winnerChannels: Int,
        val winnerEstReqPerSec: Double,
        val winnerGopSec: Double,
        val winnerBitrateBps: Long,
        val sparePresent: Boolean,
        val spareSameHostAsWinner: Boolean,
        val openWallMs: Long,
        val primeWallMs: Long,
        val openRequests: Int,
        val openBytes: Long,
        val failoverReason: String = "none",
        val outcome: String,
        val winnerSequential: Boolean = false,
        /** Mixed in: how often it ran out within a minute, for how long the video's own was heard then, and holes in the copy so far */
        val falls: Int = 0,
        val ownMs: Long = 0,
        val holes: Int = 0,
        /** Compared with the video before it was heard ([BorrowFit]): what came of the one that plays or that was asked about, by how much it's
         *  shifted, how many copies were compared, how long that took and how many requests */
        val fit: String = "none",
        val fitLaterMs: Long = 0,
        val compared: Int = 0,
        val compareWallMs: Long = 0,
        val compareRequests: Int = 0,
    ) {
        fun toJson(): String {
            fun num(v: Double): String = if (v.isFinite()) String.format(Locale.ROOT, "%.3f", v) else "0.000"
            fun safeWord(v: String): String = v.filter { it.isLetterOrDigit() || it == '-' || it == '_' }.take(16)
            return buildString {
                append('{')
                append("\"lang\":\"").append(safeWord(lang)).append("\",")
                append("\"copiesOffered\":").append(copiesOffered).append(',')
                append("\"opened\":").append(opened).append(',')
                append("\"refusedOver1Rps\":").append(refusedOver1Rps).append(',')
                append("\"allRefusedFallback\":").append(allRefusedFallback).append(',')
                append("\"winnerContainer\":\"").append(safeWord(winnerContainer)).append("\",")
                append("\"winnerHostSameAsVideo\":").append(winnerHostSameAsVideo).append(',')
                append("\"winnerTracks\":").append(winnerTracks).append(',')
                append("\"winnerChannels\":").append(winnerChannels).append(',')
                append("\"winnerEstReqPerSec\":").append(num(winnerEstReqPerSec)).append(',')
                append("\"winnerGopSec\":").append(num(winnerGopSec)).append(',')
                append("\"winnerBitrateBps\":").append(winnerBitrateBps).append(',')
                append("\"sparePresent\":").append(sparePresent).append(',')
                append("\"spareSameHostAsWinner\":").append(spareSameHostAsWinner).append(',')
                append("\"openWallMs\":").append(openWallMs).append(',')
                append("\"primeWallMs\":").append(primeWallMs).append(',')
                append("\"openRequests\":").append(openRequests).append(',')
                append("\"openBytes\":").append(openBytes).append(',')
                append("\"failoverReason\":\"").append(safeWord(failoverReason)).append("\",")
                append("\"winnerSequential\":").append(winnerSequential).append(',')
                append("\"falls\":").append(falls).append(',')
                append("\"ownMs\":").append(ownMs).append(',')
                append("\"holes\":").append(holes).append(',')
                append("\"fit\":\"").append(safeWord(fit)).append("\",")
                append("\"fitLaterMs\":").append(fitLaterMs).append(',')
                append("\"compared\":").append(compared).append(',')
                append("\"compareWallMs\":").append(compareWallMs).append(',')
                append("\"compareRequests\":").append(compareRequests).append(',')
                append("\"outcome\":\"").append(safeWord(outcome)).append('"')
                append('}')
            }
        }
    }

    fun record(entry: Entry, emit: (String) -> Unit = { Log.i(TAG, it) }): String {
        val json = entry.toJson()
        synchronized(ring) {
            if (ring.size == MAX_RECORDS) ring.removeFirst()
            ring.addLast(json)
        }
        emit(json)
        return json
    }

    fun recent(): List<String> = synchronized(ring) { ring.toList() }

    fun clear() = synchronized(ring) { ring.clear() }

    /** Why a copy wasn't used. What a connection says of itself can name the host. */
    fun words(e: Throwable): String = if (e is BorrowRefused) e.message.orEmpty() else e.javaClass.simpleName

    fun reasonOf(httpCode: Int, message: String?): String {
        val m = message.orEmpty()
        return when {
            httpCode == 429 || "429" in m -> "429"
            httpCode == 503 || "503" in m -> "503"
            "blocked" in m -> "blocked"
            "doesn't keep up" in m -> "starved"
            "enough for both" in m -> "line"
            else -> "io"
        }
    }
}
