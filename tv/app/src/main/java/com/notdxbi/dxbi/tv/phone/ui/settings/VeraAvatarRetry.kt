package com.notdxbi.dxbi.tv.phone.ui.settings

/**
 * One Avatar Chooser tile's picture load (UX audit #27).
 *
 * DiceBear's HTTP API refuses PNGs past about 10 a second (HTTP 429): opening Illustrated asks for all 36 at once,
 * and on 2026-12-20 25 of 36 came back 429. Coil never retries a failed request, so those tiles stayed blank.
 * Now a failed tile waits ([VeraAvatarRetry.backoffMs]) for a paced slot ([VeraAvatarPacer]) and tries again on its
 * own up to [VeraAvatarRetry.MAX_AUTO] times, then shows a retry mark the viewer can tap.
 */
internal enum class AvatarTilePhase { Loading, Shown, Waiting, Failed }

/** [attempt] changes each time the picture is asked for again (the tile rebuilds its request on it). */
internal data class AvatarTileState(
    val phase: AvatarTilePhase = AvatarTilePhase.Loading,
    val failures: Int = 0,
    val attempt: Int = 0,
)

internal object VeraAvatarRetry {
    /** Automatic retries after the first failure; the tile shows its retry mark after this many. */
    const val MAX_AUTO = 4
    private const val FIRST_BACKOFF_MS = 1_000L
    private const val MAX_BACKOFF_MS = 8_000L

    /** Wait before retry number [failures] (1-based): 1 s, 2 s, 4 s, 8 s, then capped at 8 s. */
    fun backoffMs(failures: Int): Long {
        if (failures <= 0) return 0L
        val shift = (failures - 1).coerceAtMost(10)
        return (FIRST_BACKOFF_MS shl shift).coerceAtMost(MAX_BACKOFF_MS)
    }

    fun loaded(s: AvatarTileState): AvatarTileState = s.copy(phase = AvatarTilePhase.Shown, failures = 0)

    /** A load failed: wait to retry while automatic retries are left, else show the retry mark. */
    fun failed(s: AvatarTileState): AvatarTileState {
        if (s.phase != AvatarTilePhase.Loading) return s
        val n = s.failures + 1
        return s.copy(phase = if (n <= MAX_AUTO) AvatarTilePhase.Waiting else AvatarTilePhase.Failed, failures = n)
    }

    /** The wait is over: ask again. */
    fun retryDue(s: AvatarTileState): AvatarTileState =
        if (s.phase == AvatarTilePhase.Waiting) s.copy(phase = AvatarTilePhase.Loading, attempt = s.attempt + 1) else s

    /** The viewer tapped a tile showing its retry mark: start over with a full set of automatic retries. */
    fun tapped(s: AvatarTileState): AvatarTileState =
        if (s.phase == AvatarTilePhase.Failed) AvatarTileState(AvatarTilePhase.Loading, failures = 0, attempt = s.attempt + 1) else s

    /** Whether a tap picks the picture (a tile still loading or waiting can be picked; its picture loads later). */
    fun tapPicks(s: AvatarTileState): Boolean = s.phase != AvatarTilePhase.Failed
}

/**
 * Spaces retried picture loads at least [spacingMs] apart across every tile, so retries stay under DiceBear's limit
 * (125 ms = 8 a second, under its 10). [reserve] returns when a retry may start: no earlier than [earliest], [now],
 * or [spacingMs] after the last reserved start.
 */
internal class VeraAvatarPacer(private val spacingMs: Long = 125L) {
    private var last = Long.MIN_VALUE

    fun reserve(now: Long, earliest: Long): Long = synchronized(this) {
        val afterLast = if (last == Long.MIN_VALUE) Long.MIN_VALUE else last + spacingMs
        val at = maxOf(now, earliest, afterLast)
        last = at
        return at
    }

    companion object {
        /** Shared by every chooser tile in the process. */
        val shared = VeraAvatarPacer()
    }
}
