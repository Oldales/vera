package com.notdxbi.dxbi.tv.playback

import kotlin.math.roundToInt

/**
 * Pure Kotlin learner boundary for [PlaybackHealthEngine]: backed by [VeraNetSpeed] in production
 * and [VeraNetSpeedCore] in pure-JVM tests.
 */
internal interface NetSpeedLearner {
    fun recordStall(
        bucket: String,
        handle: Long?,
        stallMbps: Double,
        fileMbps: Double,
        lineMbps: Double?,
    ): VeraStallVerdict

    fun recordHealthy(bucket: String, handle: Long?, downMbps: Double)

    fun recordPlayed(bucket: String, handle: Long?, fileMbps: Double)

    /** Read-only raw speed estimate for A2 startup offers (null when unknown or stale). */
    fun peekRaw(bucket: String, handle: Long?): VeraRawNetSpeed? = null
}

/** A prepared switch candidate returned by phone.veraPrepareSwitch (A2: PreparedSwitchSpec.lean). */
internal data class PreparedSwitchOffer(
    val choice: VeraQualityChoice,
    val reason: VeraSlowStart.StartupReason,
    val lightestFallback: Boolean = false,
    val sameRes: Boolean = false,
    val differentHost: Boolean = false,
)

/** Rendered offer copy and exact launch semantics for both loading-screen and mid-playback offers. */
internal data class SwitchOfferUi(
    val choice: VeraQualityChoice,
    val headline: String,
    val text: String,
    val switchLabel: String,
    val isSource: Boolean,
    val fromStart: Boolean,
    val lightestFallback: Boolean = false,
    val exact: Boolean = false,
)

/**
 * Thread-safe snapshot of main-thread playback/network state consumed on ExoPlayer's loader thread
 * by [RetryEpisodeTracker].
 */
internal data class RetrySnapshot(
    val online: Boolean,
    val offlineSince: Long,
    val backAt: Long,
    val playing: Boolean,
    val aheadMs: Long,
)

/** Discrete retry decision produced by [RetryEpisodeTracker]. */
internal sealed class RetryDecision {
    /** Defer to Media3's default LoadErrorHandlingPolicy (unknown non-transient error). */
    data object DelegateDefault : RetryDecision()

    /** Retry after [delayMs] ms. */
    data class RetryAfter(val delayMs: Long) : RetryDecision()

    /** Stop retrying (maps to C.TIME_UNSET). */
    data object GiveUp : RetryDecision()
}

/** Result of a single load error evaluation on the ExoPlayer loader thread. */
internal data class RetryOutcome(
    val decision: RetryDecision,
    val tries: Int,
    val evictPool: Boolean,
    val episodeStarted: VeraCause?,
    val retried: Boolean,
    val fatal: Boolean,
)

/**
 * Thread-safe retry episode state machine for ExoPlayer's loader thread.
 *
 * An episode runs from the first load failure until data progresses again (or recovery is noted
 * by the main thread). All mutable fields are guarded by `@Synchronized` so loader-thread error
 * callbacks and main-thread [markRecovered] / [reset] / [isOwnFatal] calls never race.
 */
internal class RetryEpisodeTracker(
    private val clock: () -> Long,
    private val jitter: (Long) -> Long = { ms -> (ms * (0.8 + Math.random() * 0.4)).toLong() },
) {
    private var open = false
    private var fatalError: Throwable? = null
    private var fatalTransient = false
    // (the last failure is one Vera knows: an unknown one keeps the player's own handling, never stricter than before)
    private var known = true
    // (the main thread saw data come again: the next failure starts a new episode)
    private var recoveredSince = false
    private var since = 0L
    private var lastAt = 0L
    private var task = -1L
    private var bytes = 0L
    private var tries = 0
    private var refusals = 0

    @Synchronized
    fun onLoadError(
        cause: VeraCause,
        error: Throwable,
        loadTaskId: Long,
        bytesLoaded: Long,
        retryAfterMs: Long?,
        snapshot: RetrySnapshot,
    ): RetryOutcome {
        val now = clock()
        var episodeStarted: VeraCause? = null
        // (a new load, data since the last failure, or half a minute without one: a new episode)
        if (!open || recoveredSince || loadTaskId != task || bytesLoaded > bytes + PROGRESS_BYTES || now - lastAt > EPISODE_GAP_MS) {
            open = true
            since = now
            tries = 0
            refusals = 0
            recoveredSince = false
            episodeStarted = cause
        }
        task = loadTaskId
        bytes = bytesLoaded
        lastAt = now
        tries++
        known = cause != VeraCause.OTHER && cause != VeraCause.HTTP_OTHER
        val evictPool = cause == VeraCause.TIMEOUT || cause == VeraCause.RESET

        val decision = when {
            cause.fatal -> RetryDecision.GiveUp
            // (a link refused: once more, as a resolver's link can be re-made; then the page's spare streams)
            cause.refused -> if (++refusals <= 1) RetryDecision.RetryAfter(1000L) else RetryDecision.GiveUp
            !cause.transient -> RetryDecision.DelegateDefault
            // (no network: a try costs nothing, so every 2 s, for two minutes)
            !snapshot.online -> if (now - snapshot.offlineSince > OFFLINE_MS) RetryDecision.GiveUp else RetryDecision.RetryAfter(2000L)
            // (not playing yet: 15 s, then the page's spare streams, as soon as before. Playing: a minute, and only once
            // there's little left to play, so a later outage with buffer left keeps trying)
            !snapshot.playing -> if (now - maxOf(since, snapshot.backAt) > START_MS) RetryDecision.GiveUp
                else RetryDecision.RetryAfter(retryAfterMs ?: DELAYS.getOrElse(tries - 1) { DELAYS.last() })
            now - maxOf(since, snapshot.backAt) > EPISODE_MS && snapshot.aheadMs < LOW_AHEAD_MS -> RetryDecision.GiveUp
            else -> {
                val base = retryAfterMs ?: DELAYS.getOrElse(tries - 1) { DELAYS.last() }
                val delay = if (retryAfterMs != null || tries <= DELAYS.size) base else jitter(base)
                RetryDecision.RetryAfter(delay)
            }
        }

        val isFatal = decision is RetryDecision.GiveUp
        if (isFatal) {
            fatalError = error
            fatalTransient = cause.transient
            open = false
        }
        return RetryOutcome(
            decision = decision,
            tries = tries,
            evictPool = evictPool,
            episodeStarted = episodeStarted,
            retried = true,
            fatal = isFatal,
        )
    }

    /** Called when [RetryDecision.DelegateDefault] fell through to Media3's policy and it returned C.TIME_UNSET. */
    @Synchronized
    fun recordDelegatedGiveUp(error: Throwable, transient: Boolean) {
        fatalError = error
        fatalTransient = transient
        open = false
    }

    /** Clears any stored fatal error (e.g. when a resolved URL hint triggers an immediate retry). */
    @Synchronized
    fun clearFatal() {
        fatalError = null
    }

    /** While an episode is open for a known cause, wait for the episode deadline instead of Media3's 3-try cap. */
    @Synchronized
    fun shouldKeepRetrying(): Boolean = open && known

    /** Main thread observed playback/buffer progress; next failure begins a fresh episode. */
    @Synchronized
    fun markRecovered() {
        recoveredSince = true
    }

    /** Whether [errorCause] is the fatal exception recorded by this tracker, and whether it was transient. */
    @Synchronized
    fun matchFatal(errorCause: Throwable?): Pair<Boolean, Boolean> {
        val ours = fatalError != null && errorCause === fatalError
        return ours to (ours && fatalTransient)
    }

    @Synchronized
    fun reset() {
        open = false
        fatalError = null
        fatalTransient = false
    }

    companion object {
        const val START_MS = 15_000L
        const val LOW_AHEAD_MS = 5_000L
        const val PROGRESS_BYTES = 512L * 1024
        const val EPISODE_GAP_MS = 30_000L
        const val EPISODE_MS = 60_000L
        const val OFFLINE_MS = 120_000L
        val DELAYS = longArrayOf(500, 1000, 2000, 4000, 8000).toList()

        /** Parses an HTTP 429/503 Retry-After header (seconds, clamped to 1..30 s) into milliseconds. */
        fun parseRetryAfterMs(headerValue: String?): Long? =
            headerValue?.trim()?.toLongOrNull()?.coerceIn(1, 30)?.times(1000)
    }
}

/** Platform-independent playback state mirrored from Media3's `Player.STATE_*`. */
internal enum class PlaybackState {
    IDLE,
    BUFFERING,
    READY,
    ENDED,
}

/**
 * Pure Kotlin, single-threaded (main-looper) playback resilience and bandwidth-learning engine.
 *
 * Owns stall tracking, [VeraStallGate], 15 s healthy lockout (`veraHealthyOk`), 120 s smooth played
 * proof (`PLAYED_PROOF_MS`), offline wait / once-per-60s reopen cooldown / give-up deadline,
 * 60 s late-subtitle reload exemption (`onReloading`), the offer to switch to a lighter stream (on the loading screen,
 * [VeraSlowStart], and after stops) & its auto-hide,
 * and problem-log stats.
 *
 * Emits immutable [UiState] snapshots and discrete [Effect] commands executed by [VeraPlayback].
 */
internal class PlaybackHealthEngine(
    val streaming: Boolean = true,
    private val throughput: VeraThroughput = VeraThroughput(),
    private val qualities: List<VeraQualityChoice> = emptyList(),
    /** The page's list for an offer to switch: every copy one could name, in the picker's order (phone) */
    private val lighter: List<VeraQualityChoice> = emptyList(),
    private val initialFileMbps: Double = 0.0,
    private val tv: Boolean = false,
    private val sourceTries: Int = 0,
    private val prepareExternal: Boolean = false,
    private val learner: NetSpeedLearner,
    private val clock: () -> Long,
    private val nanoClock: () -> Long = { System.nanoTime() },
    private val onLog: (String) -> Unit = {},
) {
    /** Immutable UI state rendered by [VeraPlayback]. */
    data class UiState(
        val bannerText: String? = null,
        val showCloseButton: Boolean = false,
        val downgradeChoice: VeraQualityChoice? = null,
        val offerUi: SwitchOfferUi? = null,
    )

    /** Discrete side-effect commands produced by state transitions. */
    sealed class Effect {
        data object Reopen : Effect()
        data object EvictPool : Effect()
        data object MarkRecovered : Effect()
        data class RecordStall(
            val bucket: String,
            val handle: Long?,
            val stallMbps: Double,
            val fileMbps: Double,
            val lineMbps: Double?,
            val verdict: VeraStallVerdict?,
        ) : Effect()

        data class RecordHealthy(
            val bucket: String,
            val handle: Long?,
            val downMbps: Double,
        ) : Effect()

        data class RecordPlayed(
            val bucket: String,
            val handle: Long?,
            val fileMbps: Double,
        ) : Effect()

        data class ScheduleGiveUp(val delayMs: Long) : Effect()
        data object CancelGiveUp : Effect()
        data class ScheduleReopenCooldown(val delayMs: Long) : Effect()
        data object FinishWithFailure : Effect()
        data class ShowTvDowngradeToast(val choice: VeraQualityChoice) : Effect()
        data class PrepareSwitch(
            val kind: String,
            val reason: VeraSlowStart.StartupReason,
            val measuredMbps: Double,
            val network: String,
            val playbackProbesUsed: Int,
        ) : Effect()
    }

    data class TickInput(
        val playbackState: PlaybackState,
        val isPlaying: Boolean,
        val currentPositionMs: Long,
        val bufferedPositionMs: Long,
        val durationMs: Long = -1L,
        val inPip: Boolean = false,
        val curtainTimedOut: Boolean = false,
    )

    data class TickResult(
        val ui: UiState,
        val effects: List<Effect>,
    )

    data class FailedResult(
        val handled: Boolean,
        val effects: List<Effect>,
    )

    data class ClosingResult(
        val troubleStats: MutableMap<String, Any>?,
        val tallyPlayedSeconds: Int?,
        val effects: List<Effect>,
    )

    // ---- Cross-thread fields (written on main thread, read by RetryEpisodeTracker on loader thread)
    @Volatile var fileSizeBytes: Long = -1L
    @Volatile var playing: Boolean = false
        private set
    @Volatile var aheadMsForRetry: Long = Long.MAX_VALUE
        private set
    @Volatile var online: Boolean = true
        private set
    @Volatile var offlineSince: Long = 0L
        private set
    @Volatile var backAt: Long = 0L
        private set
    @Volatile var waiting: Boolean = false
        private set

    fun retrySnapshot(): RetrySnapshot = RetrySnapshot(
        online = online,
        offlineSince = offlineSince,
        backAt = backAt,
        playing = playing,
        aheadMs = aheadMsForRetry,
    )

    // ---- Main-thread state
    var network: String = "other"
        private set
    private var networkHandle: Long? = null
    private var networkSet = false
    private var started = false
    private var closed = false
    /** (read on the player's own thread too: [fileMbps], for how long a stop waits) */
    @Volatile var durationMs: Long = -1L

    private var reopened = false
    private var reopening = false

    private var startedAt = 0L
    private var startMs = -1L
    private var playingSince = 0L
    private var playedMs = 0L
    private var lastSeekAt = 0L
    var stallSince: Long = 0L
        private set
    private var stallKept = false
    private var stalls = 0
    private var stallMs = 0L
    private var stallMax = 0L
    private var retries = 0
    private var recoveries = 0
    private var recoveryMs = 0L
    private var episodeAt = 0L
    private var bufferedAtError = 0L
    private var stalledInEpisode = false
    private var cause: VeraCause? = null
    private var networkAtError: String? = null
    private var aheadMs = -1L
    private var outcome: String? = null
    private var reported = false

    // REV 92 / 143 / 144: bandwidth-bound stall tracking & adaptive downgrade state
    private var stallMbps: Double? = null
    private var bandwidthStalls = 0
    private var lastBwStallMbps: Double? = null
    private var stallCountedBw = false
    /** This stop has its offer: another one mustn't take its place under the viewer's finger */
    private var stallOffered = false
    private val stallGate = VeraStallGate()
    private var stallEntryMbps = 0.0
    private var stallEntryEpoch = -1
    private var stallHostNoted = false
    private var netCounted = 0
    private var netHost = 0
    private var lastLineMbps: Double? = null
    private var speedRecorded = false
    private var smoothFromMs = 0L
    private var playedProved = false
    private var stallToldEpoch = -1
    private var stallToldPlayedMs = 0L
    private var downgradeReady = false
    private var downgradeDismissed = false
    private var downgradeChoice: VeraQualityChoice? = null
    private var offerUi: SwitchOfferUi? = null
    private var smoothSince = 0L
    /** A2 prepared switch state before frame 1 */
    private var prepareInFlight = false
    private var probesUsed = 0
    private var sourceExhausted = false
    private var lighterExhausted = false
    private var loadingOfferShown = false
    /** The offer's: the most a stream may weigh on this connection, and whether the loading screen made it */
    var offerBudgetMbps = 0.0
        private set
    var offerFromStart = false
        private set
    // Vera: when the player last rebuilt its video at the same place (reloading), until it's ready again
    var reloadAt: Long = 0L

    var uiState: UiState = UiState()
        private set

    fun updateMediaInfo(fileSizeBytes: Long = this.fileSizeBytes, durationMs: Long = this.durationMs) {
        if (fileSizeBytes > 0L) this.fileSizeBytes = fileSizeBytes
        if (durationMs > 0L) this.durationMs = durationMs
    }

    fun onStarted(initialOnline: Boolean, initialBucket: String, initialHandle: Long?): List<Effect> {
        if (!streaming || closed) return emptyList()
        started = true
        startedAt = clock()
        online = initialOnline
        if (!initialOnline) offlineSince = startedAt
        setNetwork(initialBucket, initialHandle)
        return emptyList()
    }

    /** (REV 143) A new network: bursts measured on the one before say nothing about it (NetBudgetSpec.lean, 14) */
    fun setNetwork(bucket: String, handle: Long?) {
        // (the playback's first network isn't a change: sockets made before it, a link check's, are on it: epoch 0)
        val first = !networkSet
        networkSet = true
        if (first) throughput.firstNetwork(handle)
        if (!first && (bucket != network || handle != networkHandle)) {
            throughput.networkChanged(nanoClock(), handle)
            // (REV 144, fix 3: two smooth minutes prove only the network they were played on)
            smoothFromMs = playedNow(clock())
            onLog("network $network → $bucket: connection measurements start again")
        }
        network = bucket
        networkHandle = handle
    }

    fun onCapabilitiesChanged(bucket: String, handle: Long?): List<Effect> {
        if (closed) return emptyList()
        setNetwork(bucket, handle)
        return emptyList()
    }

    fun onNetworkLost(): List<Effect> {
        if (closed) return emptyList()
        val now = clock()
        // (the default network's callback: lost means none now; a network taking over calls onAvailable. Asking for the
        // active network here could still get the one just lost)
        if (online) offlineSince = now
        online = false
        setNetwork("no network", null)
        // (the first error often comes before Android says the network is gone: that's what it was)
        if (episodeAt > 0 && recoveries == 0 && now - episodeAt < 5000) {
            cause = VeraCause.OFFLINE
            networkAtError = "no network"
        }
        return listOf(Effect.EvictPool)
    }

    fun onNetworkBack(bucket: String, handle: Long?): List<Effect> {
        if (closed) return emptyList()
        val now = clock()
        if (!online) backAt = now
        online = true
        setNetwork(bucket, handle)
        // (a socket from the network before is dead: retries open new ones)
        val effects = mutableListOf<Effect>(Effect.EvictPool)
        if (waiting) {
            waiting = false
            reopening = true
            effects += Effect.CancelGiveUp
            effects += Effect.Reopen
        }
        return effects
    }

    /** The player failed: returns handled = true when waiting for network or reopening once instead of closing now. */
    fun onFailed(isOwnFatal: Boolean, isFatalTransient: Boolean): FailedResult {
        if (!streaming || closed || !started) return FailedResult(false, emptyList())
        if (!isOwnFatal || !isFatalTransient || reopened || !playing) {
            if (isOwnFatal && outcome == null) outcome = "gave up"
            return FailedResult(false, emptyList())
        }
        val left = RetryEpisodeTracker.OFFLINE_MS - (clock() - offlineSince)
        // (two minutes without a network already: it closes as before)
        if (!online && left <= 0) {
            outcome = "gave up"
            return FailedResult(false, emptyList())
        }
        reopened = true
        stallKept = true
        return if (online) {
            waiting = false
            reopening = true
            FailedResult(true, listOf(Effect.CancelGiveUp, Effect.EvictPool, Effect.Reopen))
        } else {
            waiting = true
            FailedResult(true, listOf(Effect.ScheduleGiveUp(left)))
        }
    }

    fun onGiveUpTimeout(): List<Effect> {
        if (closed || !waiting) return emptyList()
        waiting = false
        outcome = "gave up"
        return listOf(Effect.FinishWithFailure)
    }

    fun onReopenCooldownElapsed() {
        reopened = false
    }

    fun reloadWait(now: Long): Boolean = reloadAt > 0 && now - reloadAt < RELOAD_MS

    /**
     * The player rebuilds its video where it is (a subtitle that came later: PlayerActivity's
     * attachLateSubtitlesAndSelect): the wait for it to load again is neither a stall nor a slow connection.
     */
    fun onReloading(): List<Effect> {
        if (!streaming || closed) return emptyList()
        val now = clock()
        val effects = endStall(now)
        reloadAt = now
        return effects
    }

    fun onEpisodeStarted(c: VeraCause, bufferedPositionMs: Long, currentPositionMs: Long) {
        if (!started || closed) return
        val now = clock()
        if (episodeAt == 0L) {
            episodeAt = now
            bufferedAtError = bufferedPositionMs
            stalledInEpisode = false
        }
        if (cause == null) {
            cause = if (!online) VeraCause.OFFLINE else c
            networkAtError = network
            aheadMs = (bufferedPositionMs - currentPositionMs).coerceAtLeast(0)
        }
        if (stallMbps == null) stallMbps = throughput.recentMbps(now)
    }

    fun onRetried() {
        retries++
    }

    fun onPlaybackStateChanged(state: PlaybackState, playWhenReady: Boolean, now: Long = clock()): List<Effect> {
        if (!started || closed) return emptyList()
        val effects = mutableListOf<Effect>()
        when (state) {
            PlaybackState.BUFFERING -> {
                if (startMs >= 0 && playWhenReady && now - lastSeekAt > 1000 && stallSince == 0L && !reloadWait(now)) {
                    stallSince = now
                    smoothFromMs = playedNow(now)
                    stallCountedBw = false
                    stallOffered = false
                    stallGate.begin()
                    smoothSince = 0L
                    val recent = throughput.recentMbps(now)
                    if (stallMbps == null) stallMbps = recent
                    // (the learner hears of it once it has lasted BW_STALL_MIN_MS, noteBandwidthStall, or at its end
                    // when it was shorter, with the speed it began at: endStall; through stallGate either way)
                    stallEntryMbps = 0.0
                    stallHostNoted = false
                    if (online && recent > 0.0) {
                        val f = fileMbps()
                        if (VeraNetSpeedCore.belowFile(recent, f)) {
                            lastBwStallMbps = recent
                            stallEntryMbps = recent
                            stallEntryEpoch = throughput.epochNow()
                        }
                    }
                    if (episodeAt > 0) stalledInEpisode = true
                }
                if (episodeAt > 0 && now - lastSeekAt > 1000 && !reloadWait(now)) stalledInEpisode = true
            }
            PlaybackState.READY -> {
                reloadAt = 0L
                effects += endStall(now)
            }
            // (the wait for the connection is part of the stall it ended)
            PlaybackState.IDLE -> if (!stallKept) effects += endStall(now)
            PlaybackState.ENDED -> effects += endStall(now)
        }
        return effects
    }

    /** Marks buffering during an open error episode even if already in a stall or reload wait. */
    fun noteBufferingDuringEpisode(now: Long = clock()) {
        if (episodeAt > 0 && now - lastSeekAt > 1000 && !reloadWait(now)) stalledInEpisode = true
    }

    fun onPlayWhenReadyChanged(playWhenReady: Boolean): List<Effect> =
        if (!playWhenReady) endStall(clock()) else emptyList()

    fun onSeek(): List<Effect> {
        val now = clock()
        lastSeekAt = now
        // (a seek ends a stall: the wait after it is the seek's)
        return if (!reopening) endStall(now) else emptyList()
    }

    /** Returns true when this call recorded the playback's very first frame. */
    fun onFirstFrame(): Boolean {
        val first = startMs < 0
        if (first) {
            startMs = clock() - startedAt
            // A2: a late-starting server's "Try another source" clears on frame 1;
            // lighter-copy offers wait until playback is actually moving (onIsPlayingChanged(true)).
            if (prepareExternal && offerFromStart && downgradeReady && offerUi?.isSource == true) {
                downgradeReady = false
                loadingOfferShown = false
                uiState = uiState.copy(downgradeChoice = null, offerUi = null)
            }
        }
        playing = true
        return first
    }

    /** Returns true when transitioning to playing recorded the playback's very first frame. */
    fun onIsPlayingChanged(isPlaying: Boolean): Boolean {
        val now = clock()
        if (isPlaying) {
            val first = onFirstFrame()
            if (prepareExternal && offerFromStart && downgradeReady) {
                downgradeReady = false
                loadingOfferShown = false
                uiState = uiState.copy(downgradeChoice = null, offerUi = null)
            }
            playingSince = now
            return first
        } else if (playingSince > 0) {
            playedMs += now - playingSince
            playingSince = 0
        }
        return false
    }

    fun onTick(input: TickInput): TickResult {
        if (closed || !started) return TickResult(UiState(), emptyList())
        if (input.durationMs > 0L) durationMs = input.durationMs
        val now = clock()
        val effects = mutableListOf<Effect>()
        // (data came again: the episode is over)
        if (episodeAt > 0 && !waiting && input.playbackState != PlaybackState.IDLE &&
            (input.bufferedPositionMs > bufferedAtError + 1000 || (stalledInEpisode && input.playbackState == PlaybackState.READY))
        ) {
            recovered(now, effects)
        }
        aheadMsForRetry = (input.bufferedPositionMs - input.currentPositionMs).coerceAtLeast(0)
        val buffering = input.playbackState == PlaybackState.BUFFERING || input.playbackState == PlaybackState.IDLE
        if (stallSince > 0) {
            val stallAge = now - stallSince
            if (stallAge >= BW_STALL_MIN_MS) noteBandwidthStall(now, stallAge, effects)
        } else if (downgradeReady && input.isPlaying) {
            if (smoothSince == 0L) smoothSince = now
            else if (now - smoothSince >= DOWNGRADE_HIDE_SMOOTH_MS) downgradeReady = false
        }
        noteSlowStart(
            now,
            loading = playingSince == 0L && playedMs == 0L && buffering,
            inPip = input.inPip,
            curtainTimedOut = input.curtainTimedOut,
            effects = effects,
        )
        maybeRecordHealthy(now, forceClosing = false, effects = effects)
        maybeRecordPlayed(now, effects = effects)

        val text = when {
            input.inPip -> null
            waiting -> "Waiting for the connection…"
            episodeAt > 0 && buffering && !online -> "Waiting for the connection…"
            (episodeAt > 0 || reopening) && buffering -> "Reconnecting…"
            else -> null
        }
        val rawTarget = if (downgradeReady && !downgradeDismissed && !input.inPip && !input.curtainTimedOut && online && !waiting) downgradeChoice else null
        val shownDowngrade = if (tv) {
            if (rawTarget != null) {
                downgradeDismissed = true
                downgradeReady = false
                effects += Effect.ShowTvDowngradeToast(rawTarget)
            }
            null
        } else {
            rawTarget
        }
        val ui = UiState(
            bannerText = text,
            showCloseButton = text == "Waiting for the connection…",
            downgradeChoice = shownDowngrade,
            offerUi = if (shownDowngrade != null) offerUi else null,
        )
        uiState = ui
        return TickResult(ui, effects)
    }

    fun onDowngradeAccepted(): VeraQualityChoice? {
        val target = downgradeChoice ?: return null
        downgradeDismissed = true
        downgradeReady = false
        uiState = uiState.copy(downgradeChoice = null, offerUi = null)
        return target
    }

    fun acceptedOfferUi(): SwitchOfferUi? = offerUi

    fun onDowngradeDismissed(): UiState {
        downgradeDismissed = true
        downgradeReady = false
        uiState = uiState.copy(downgradeChoice = null, offerUi = null)
        return uiState
    }

    /** A2: receives the result of [Effect.PrepareSwitch]. Never shows a dead button or swaps an already-shown offer. */
    fun onPrepareSwitchResult(
        reason: VeraSlowStart.StartupReason,
        offer: PreparedSwitchOffer?,
        probesDelta: Int,
    ) {
        prepareInFlight = false
        if (probesDelta > 0) probesUsed = (probesUsed + probesDelta).coerceAtMost(VeraSlowStart.MAX_PROBES_PER_PLAYBACK)
        if (closed || downgradeDismissed || loadingOfferShown || playingSince > 0L || playedMs > 0L || !online || waiting) return
        if (offer == null) {
            if (reason == VeraSlowStart.StartupReason.ZERO_BYTES || reason == VeraSlowStart.StartupReason.SLOW_SERVER) {
                sourceExhausted = true
            } else {
                lighterExhausted = true
            }
            return
        }
        val ui = veraOfferUi(offer.choice, offer.reason, offer.lightestFallback, offer.sameRes)
        downgradeChoice = offer.choice
        offerUi = ui
        offerFromStart = true
        offerBudgetMbps = if (ui.isSource) 0.0 else offerBudgetMbps
        downgradeReady = true
        loadingOfferShown = true
    }

    fun fileMbps(): Double {
        val sz = fileSizeBytes
        val seconds = durationMs.takeIf { it > 0L }?.div(1000.0)
        if (sz > 0L && seconds != null) return (sz * 8.0) / (seconds * 1_000_000.0)
        return if (initialFileMbps > 0.0) initialFileMbps else 0.0
    }

    private fun noteBandwidthStall(now: Long, stallAgeMs: Long, effects: MutableList<Effect>) {
        if (!online) return
        val f = fileMbps()
        if (f <= 0.0) return
        val recent = throughput.recentMbps(now)
        val rate = if (recent > 0.0) recent else (stallMbps ?: 0.0)
        // (REV 143: the learner's own threshold, in whole tenths, so the two never disagree)
        if (!VeraNetSpeedCore.belowFile(rate, f)) return
        lastBwStallMbps = rate
        // (REV 143: one write per buffering episode, judged against this network's last minute of bursts; only with
        // this network's own bytes: stallMbps, from before a handoff maybe, stays for the problem log and Quality)
        if (recent > 0.0) learnStall(now, recent, f, "after ${stallAgeMs} ms", effects)
        if (!stallCountedBw && stallAgeMs >= BW_STALL_MIN_MS && rate < f * 0.85) {
            stallCountedBw = true
            bandwidthStalls++
            smoothSince = 0L
        }
        if (!downgradeDismissed && !stallOffered && stallCountedBw && (bandwidthStalls >= 2 || stallAgeMs >= BW_SINGLE_STALL_MS)) {
            val candidate = veraPickDowngrade(qualities, f, rate, network, lighter)
            if (candidate != null) {
                offer(candidate, rate, fromStart = false)
                stallOffered = true
            }
        }
    }

    private fun offer(choice: VeraQualityChoice, measuredMbps: Double, fromStart: Boolean) {
        val budget = VeraSlowStart.budgetMbps(measuredMbps, network)
        val lightestFallback = budget > 0.0 && choice.mbps > 0.0 && veraTenths(choice.mbps) * 100L > veraTenths(measuredMbps) * VeraSlowStart.headroomPercent(network)
        downgradeChoice = choice
        offerBudgetMbps = budget
        offerFromStart = fromStart
        offerUi = veraOfferUi(
            choice,
            if (fromStart) VeraSlowStart.StartupReason.SLOW_START else VeraSlowStart.StartupReason.NONE,
            lightestFallback = lightestFallback,
            sameRes = sameResolution(choice),
        ).copy(fromStart = fromStart, exact = false)
        downgradeReady = true
    }

    /**
     * The slow start's offer, once: the connection is far too slow for this file and a lighter one fits it
     * (SlowStartSpec.lean), or on Android phone (A2: PreparedSwitchSpec.lean) classified across known-slow,
     * zero-bytes, slow-server, and slow-start and probed sequentially before showing.
     */
    private fun noteSlowStart(
        now: Long,
        loading: Boolean,
        inPip: Boolean,
        curtainTimedOut: Boolean,
        effects: MutableList<Effect>,
    ) {
        if (tv || !streaming || downgradeReady) return
        val flow = throughput.startFlow()
        val file = fileMbps()
        if (!prepareExternal) {
            if (!VeraSlowStart.tooSlow(now - startedAt, !loading, online, waiting, downgradeDismissed, file, flow)) return
            val measured = VeraSlowStart.measuredMbps(flow)
            val choice = VeraSlowStart.offer(lighter, file, measured, network) ?: return
            offer(choice, measured, fromStart = true)
            return
        }
        if (prepareInFlight || loadingOfferShown || probesUsed >= VeraSlowStart.MAX_PROBES_PER_PLAYBACK) return
        val known = learner.peekRaw(network, networkHandle)
        val hasLighter = !lighterExhausted && lighter.any { !it.current && it.link.isNotEmpty() && veraTenths(it.mbps) < veraTenths(file) }
        val knownMeasured = known?.mbps ?: 0.0
        val flowMeasured = VeraSlowStart.measuredMbps(flow)
        val prelimMeasured = if (flow.flowMs >= VeraSlowStart.FROM_FLOW_MS && flowMeasured > 0.0) flowMeasured else knownMeasured
        val hasFittingLighter = hasLighter && prelimMeasured > 0.0 && VeraSlowStart.offer(lighter, file, prelimMeasured, network) != null
        val decision = VeraSlowStart.classifyStartup(
            ageMs = now - startedAt,
            started = !loading,
            online = online,
            waiting = waiting,
            dismissed = downgradeDismissed,
            inPip = inPip,
            curtainTimedOut = curtainTimedOut,
            fileMbps = file,
            flow = flow,
            known = known,
            sourceTries = sourceTries,
            hasAltSource = !sourceExhausted,
            hasLighter = hasLighter,
            hasFittingLighter = hasFittingLighter,
        )
        if (decision.reason == VeraSlowStart.StartupReason.NONE) return
        val kind = if (decision.kind == VeraSlowStart.StartupOfferKind.ANOTHER_SOURCE) "source" else "lighter"
        val measured = if (decision.reason == VeraSlowStart.StartupReason.KNOWN_SLOW) knownMeasured else flowMeasured
        offerBudgetMbps = if (kind == "source") 0.0 else VeraSlowStart.budgetMbps(measured, network)
        prepareInFlight = true
        effects += Effect.PrepareSwitch(kind = kind, reason = decision.reason, measuredMbps = measured, network = network, playbackProbesUsed = probesUsed)
    }

    /** Whether [choice] is another copy in the resolution that plays */
    fun sameResolution(choice: VeraQualityChoice): Boolean =
        choice.res > 0 && qualities.any { it.current && it.res == choice.res }

    /**
     * (REV 143) Tells the learner of this buffering episode's stall, through [stallGate]: the first one the learner
     * takes is the episode's one write (NetBudgetSpec.lean, section 13); one it doesn't count leaves the gate open.
     */
    private fun learnStall(now: Long, rate: Double, fileMbps: Double, at: String, effects: MutableList<Effect>) {
        if (!stallGate.isOpen()) return
        val line = throughput.lineMbps(now)
        var verdict: VeraStallVerdict? = null
        stallGate.attempt {
            stallToldEpoch = throughput.epochNow()
            stallToldPlayedMs = playedMs + if (playingSince > 0) (now - playingSince) else 0L
            val v = learner.recordStall(network, networkHandle, rate, fileMbps, line)
            verdict = v
            v == VeraStallVerdict.COUNTS
        }
        line?.let { lastLineMbps = it }
        when (verdict) {
            VeraStallVerdict.COUNTS -> netCounted++
            VeraStallVerdict.LINE_CARRIED -> if (!stallHostNoted) { stallHostNoted = true; netHost++ }
            else -> {}
        }
        effects += Effect.RecordStall(network, networkHandle, rate, fileMbps, line, verdict)
        onLog(
            "stall $at: ${verdict?.word ?: "?"}" +
                if (verdict == VeraStallVerdict.COUNTS) " (this stall's one write)" else " (may try again this stall)",
        )
    }

    private fun maybeRecordHealthy(now: Long, forceClosing: Boolean, effects: MutableList<Effect>) {
        if (speedRecorded || bandwidthStalls > 0 || !online) return
        val totalPlayed = playedMs + if (playingSince > 0) (now - playingSince) else 0L
        if (!veraHealthyOk(throughput.epochNow(), totalPlayed, stallToldEpoch, stallToldPlayedMs)) {
            if (forceClosing) onLog("no healthy speed kept: the learner heard of a stall on this network less than 15 s of playing ago")
            return
        }
        if (!forceClosing && totalPlayed < HEALTHY_RECORD_MS) return
        // (REV 143: only what was measured on this network: a handoff starts it again)
        val down = throughput.networkMedianMbps() ?: return
        if (down > 0.0) {
            learner.recordHealthy(network, networkHandle, down)
            speedRecorded = true
            effects += Effect.RecordHealthy(network, networkHandle, down)
        }
    }

    private fun playedNow(now: Long) = playedMs + if (playingSince > 0) (now - playingSince) else 0L

    /**
     * (REV 144, fix 3: NetBudgetSpec.lean's `played`) Two minutes of playing on this network with no stall since: it
     * carries this file, so its learned limit rises to at least the file's rate (played_proves). Once a playback.
     */
    private fun maybeRecordPlayed(now: Long, effects: MutableList<Effect>) {
        if (playedProved || !streaming || !online || stallSince > 0 || bandwidthStalls > 0) return
        if (playedNow(now) - smoothFromMs < PLAYED_PROOF_MS) return
        val f = fileMbps()
        if (f <= 0.0) return
        playedProved = true
        learner.recordPlayed(network, networkHandle, f)
        effects += Effect.RecordPlayed(network, networkHandle, f)
    }

    private fun recovered(now: Long, effects: MutableList<Effect>) {
        recoveries++
        recoveryMs += now - episodeAt
        episodeAt = 0L
        effects += Effect.MarkRecovered
        // (a reopen that worked: another may be needed for a later outage, a minute on)
        if (reopened) effects += Effect.ScheduleReopenCooldown(REOPEN_COOLDOWN_MS)
        outcome = if (reopening) "reopened" else "recovered"
        reopening = false
    }

    fun endStall(now: Long = clock()): List<Effect> {
        stallKept = false
        if (stallSince == 0L) return emptyList()
        val effects = mutableListOf<Effect>()
        val ms = now - stallSince
        // (a long stall's last try: also when a tick counted it for Quality but the learner refused it, the gate still open)
        if (ms >= BW_STALL_MIN_MS && (!stallCountedBw || stallGate.isOpen())) {
            noteBandwidthStall(now, ms, effects)
        } else if (ms in SHORT_STALL_MS until BW_STALL_MIN_MS && online && stallEntryMbps > 0.0 && stallEntryEpoch == throughput.epochNow()) {
            // (REV 143: a short stall that began below the file's rate still teaches the learner, once, as REV 142's write
            // at its start did; a blip under SHORT_STALL_MS doesn't; and only on the network it began on)
            val f = fileMbps()
            if (f > 0.0) learnStall(now, stallEntryMbps, f, "of $ms ms (short)", effects)
        }
        stallSince = 0L
        stallCountedBw = false
        stallEntryMbps = 0.0
        stallGate.finish()
        if (ms < SHORT_STALL_MS) return effects
        stalls++
        stallMs += ms
        stallMax = maxOf(stallMax, ms)
        return effects
    }

    /** REV 92: true when this playback gave up while online because wire throughput was below the file's bitrate */
    fun gaveUpOnBandwidth(): Boolean {
        if (!streaming || !online) return false
        val f = fileMbps()
        if (f <= 0.0) return false
        val measured = lastBwStallMbps ?: stallMbps ?: return false
        return measured > 0.0 && measured < f * 0.90
    }

    /** Slow to start, a stall of more than 2 s, or any retry. */
    fun trouble(): Boolean {
        val now = clock()
        return (startMs < 0 && now - startedAt > 5000) || startMs > 5000 ||
            stallMax > 2000 || (stallSince > 0 && now - stallSince > 2000) || retries > 0
    }

    private fun closingWhileRecovering() = waiting || (episodeAt > 0 && outcome != "gave up")

    /** What the problem log keeps of this playback (merged into a failure's entry, or its own at the close). */
    fun stats(): MutableMap<String, Any>? = buildStats(null)

    private fun buildStats(effects: MutableList<Effect>?): MutableMap<String, Any>? {
        if (!streaming || !started) return null
        val now = clock()
        if (stallSince > 0) {
            val e = endStall(now)
            effects?.addAll(e)
        }
        if (episodeAt > 0 && outcome == null) outcome = "gave up"
        val out = linkedMapOf<String, Any>()
        val start = if (startMs >= 0) startMs else now - startedAt
        out["startSeconds"] = (start / 1000.0).roundToInt().coerceIn(0, 3600)
        if (startMs < 0) out["outcome"] = "closed before start"
        if (stalls > 0) {
            out["stalls"] = stalls
            out["stallSeconds"] = (stallMs / 1000.0).roundToInt()
            out["stallMax"] = (stallMax / 1000.0).roundToInt()
        }
        if (retries > 0) out["retries"] = retries
        if (recoveries > 0) {
            out["recoveries"] = recoveries
            out["recoverySeconds"] = (recoveryMs / 1000.0).roundToInt()
        }
        outcome?.let { out["outcome"] = it }
        cause?.let { out["cause"] = it.word }
        (networkAtError ?: network).let { out["network"] = it }
        if (aheadMs >= 0) out["aheadSeconds"] = (aheadMs / 1000).toInt().coerceIn(0, 3600)
        val seconds = durationMs.takeIf { it > 0L }?.div(1000.0)
        val sz = fileSizeBytes
        if (sz > 0 && seconds != null) out["mbps"] = (sz * 8 / seconds / 1_000_000).roundToInt().coerceIn(0, 2000)
        throughput.medianMbps()?.let { out["downMbps"] = it.roundToInt().coerceIn(0, 2000) }
        stallMbps?.let { out["stallMbps"] = it.roundToInt().coerceIn(0, 2000) }
        // (REV 143: what "Adapt to connection speed" made of this playback's stalls)
        lastLineMbps?.let { out["lineMbps"] = it.roundToInt().coerceIn(0, 2000) }
        if (netCounted > 0) out["netCounted"] = netCounted
        if (netHost > 0) out["netHost"] = netHost
        throughput.ttfbMs()?.let { out["ttfbMs"] = it.toInt().coerceIn(0, 60000) }
        return out
    }

    /** The player failed: what went wrong before, merged into the failure's own entry (then none of its own at the close). */
    fun withFailure(): Map<String, Any>? {
        if (!streaming || !started || reported) return null
        reported = true
        return if (trouble()) stats() else null
    }

    /** The player is closing (or another one replaced it): computes log stats, tally seconds, and closing healthy write. */
    fun onClosing(durationMs: Long = -1L): ClosingResult {
        if (!streaming || closed) return ClosingResult(null, null, emptyList())
        if (durationMs > 0L) this.durationMs = durationMs
        val effects = mutableListOf<Effect>()
        var troubleStats: MutableMap<String, Any>? = null
        if (started && !reported) {
            val hasTrouble = trouble()
            // (asked before stats(), which counts an episode still open as given up)
            val recovering = closingWhileRecovering()
            val s = buildStats(effects)
            if (s != null && hasTrouble) {
                if (recovering) s["outcome"] = "closed while reconnecting"
                troubleStats = s
            }
        }
        val now = clock()
        if (playingSince > 0) playedMs += now - playingSince
        playingSince = 0
        maybeRecordHealthy(now, forceClosing = true, effects = effects)
        val tally = if (startMs >= 0) (playedMs / 1000).toInt() else null
        closed = true
        return ClosingResult(troubleStats, tally, effects)
    }

    fun onRelease() {
        closed = true
    }

    companion object {
        const val BW_STALL_MIN_MS = 2_000L
        const val SHORT_STALL_MS = 250L
        const val RELOAD_MS = 60_000L
        const val REOPEN_COOLDOWN_MS = 60_000L
        const val BW_SINGLE_STALL_MS = 10_000L
        const val HEALTHY_RECORD_MS = 15_000L
        const val PLAYED_PROOF_MS = 120_000L
        const val DOWNGRADE_HIDE_SMOOTH_MS = 30_000L
    }
}

/**
 * Whether a slow connection can be why the player stopped with [errorCode]. Not for a file it couldn't read or decode
 * (ExoPlayer's codes from 3000 up): that is told as it is, so the link is skipped as a broken one and the next pick isn't
 * made smaller for it (`withSlowConnection` in StreamRetrySpec.lean).
 */
internal fun veraBlamesConnection(errorCode: Int): Boolean = errorCode < 3000
