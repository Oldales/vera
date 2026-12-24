package com.notdxbi.dxbi.tv.playback

/**
 * Pure-Kotlin state machine and timer coordinator for Android playback launch,
 * in-player seamless transition covers, and fallback covers across both mobile and TV flavors.
 *
 * All tokens come from a single positive monotonic sequence (1, 2, 3, ...), shared by
 * in-player transition holds ([beginTransition]) and pre-player / fallback covers
 * ([allocateCoverToken] / [beginFallbackCover]).
 *
 * Concurrency invariant: every [TransitionHost], [FallbackCoverPort], [CoordinatorScheduler],
 * and [Callbacks] invocation runs OUTSIDE `synchronized(this)`.
 */
interface CoordinatorClock {
    fun elapsedMs(): Long
}

interface CoordinatorScheduler {
    interface Cancellable {
        fun cancel()
    }

    fun schedule(id: String, delayMs: Long, action: () -> Unit): Cancellable
    fun cancel(id: String)
}

object NoOpCoordinatorScheduler : CoordinatorScheduler {
    private val noop = object : CoordinatorScheduler.Cancellable {
        override fun cancel() = Unit
    }

    override fun schedule(id: String, delayMs: Long, action: () -> Unit): CoordinatorScheduler.Cancellable = noop
    override fun cancel(id: String) = Unit
}

/** Outgoing PlayerActivity kept on screen as a solid-black cover during Play Next, Quality switch, or automatic retry. */
interface TransitionHost {
    fun launchNext(token: Int, json: String)
    fun dismissTransition(seamless: Boolean)

    /**
     * Vera: it has a screen of its own and goes on waiting after the 10 s, so the phone shows no cover then, and it hears
     * how the page's look ended whenever that is (a TV: `CastLooking`). [dismissTransition] is seamless at the 10 s.
     */
    val waitsOn: Boolean get() = false
}

/**
 * Narrow port implemented once in mobile `Phone.kt` (wrapping `VeraStarting` + `VeraSaved.pageFailed`)
 * and no-oped on TV ([NoOpFallbackCoverPort]).
 */
interface FallbackCoverPort {
    fun showCover(token: Int, label: String, instant: Boolean): Boolean
    fun ownsCover(token: Int): Boolean
    fun dismissCover(token: Int, snap: Boolean)
    fun cancelCurrent(): Boolean
}

object NoOpFallbackCoverPort : FallbackCoverPort {
    override fun showCover(token: Int, label: String, instant: Boolean): Boolean = false
    override fun ownsCover(token: Int): Boolean = false
    override fun dismissCover(token: Int, snap: Boolean) = Unit
    override fun cancelCurrent(): Boolean = false
}

class PlaybackTransitionCoordinator(
    @Volatile var clock: CoordinatorClock,
    @Volatile var scheduler: CoordinatorScheduler = NoOpCoordinatorScheduler,
    @Volatile var fallbackCover: FallbackCoverPort = NoOpFallbackCoverPort,
    @Volatile var callbacks: Callbacks = NoOpCallbacks,
    private val parsePlayToken: (String) -> Int = { 0 },
) {
    interface Callbacks {
        fun hasListener(): Boolean
        fun ownsPlayback(playbackId: String): Boolean
        fun isPlaybackActive(json: String): Boolean
        fun isPlayerActive(playbackId: String): Boolean
        fun takeQueuedClose(playbackId: String): Boolean
        fun closeAbandonedPlayback(playbackId: String, startMs: Long)
        fun onCancelNext(token: Int)
        fun onPlayerShown(playbackId: String)
        fun onTransitionAwake(awake: Boolean)
        fun onFallbackLaunch(json: String)
        fun onFallbackCancelled(token: Int)
    }

    object NoOpCallbacks : Callbacks {
        override fun hasListener(): Boolean = false
        override fun ownsPlayback(playbackId: String): Boolean = false
        override fun isPlaybackActive(json: String): Boolean = false
        override fun isPlayerActive(playbackId: String): Boolean = false
        override fun takeQueuedClose(playbackId: String): Boolean = false
        override fun closeAbandonedPlayback(playbackId: String, startMs: Long) = Unit
        override fun onCancelNext(token: Int) = Unit
        override fun onPlayerShown(playbackId: String) = Unit
        override fun onTransitionAwake(awake: Boolean) = Unit
        override fun onFallbackLaunch(json: String) = Unit
        override fun onFallbackCancelled(token: Int) = Unit
    }

    private data class PendingTransition(
        val token: Int,
        val host: TransitionHost,
        val label: String,
        var foreground: Boolean = true,
    )

    private data class Replacement(
        val handoffToken: Int,
        val host: TransitionHost,
        val label: String,
        val json: String,
        val playToken: Int,
        val playbackId: String,
        val startMs: Long,
        var registered: Boolean = false,
        var foreground: Boolean = true,
        var started: Boolean = false,
        var deferScheduled: Boolean = false,
        var registeredGraceUsed: Boolean = false,
        val ownedAtHandoff: Boolean = false,
    )

    /**
     * Active fallback awaiting MainActivity / JS handoff.
     * For positive JS tokens (`token > 0`), [coverToken] is always equal to [token] when a cover is shown
     * (zero token translation). For independent plays (`token == 0`), [coverToken] holds the cover's own
     * monotonic token so `PlayerActivity` can dismiss it on first draw or Back.
     */
    private data class Fallback(
        val token: Int,
        val coverToken: Int,
        val hasCover: Boolean,
        val expiresAtMs: Long,
        /** Vera: who still waits for it ([TransitionHost.waitsOn]) */
        val waiting: TransitionHost? = null,
    )

    private var tokenSeq = 0
    private var firstDrawSeq = 0
    private var pendingTransition: PendingTransition? = null
    private val replacingTransitions = mutableMapOf<Int, Replacement>()
    private var fallback: Fallback? = null
    private var lastAwake = false
    private var activeMainLaunchPlaybackId: String? = null
    private val activeFirstDrawKeys = java.util.IdentityHashMap<Any, Int>()

    // Bounded sets of recent cover-backed and consumed-fallback tokens (single unified token space).
    private val coverTokens = LinkedHashSet<Int>()
    private val consumedFallbacks = LinkedHashSet<Int>()

    private fun nextTokenLocked(): Int {
        if (tokenSeq == Int.MAX_VALUE) tokenSeq = 0
        return ++tokenSeq
    }

    private fun markCoverTokenLocked(token: Int) {
        if (token <= 0) return
        coverTokens.remove(token)
        coverTokens.add(token)
        while (coverTokens.size > MAX_TRACKED_TOKENS) {
            coverTokens.remove(coverTokens.first())
        }
    }

    private fun unmarkCoverTokenLocked(token: Int) {
        if (token <= 0) return
        coverTokens.remove(token)
    }

    private fun markConsumedFallbackLocked(token: Int) {
        if (token <= 0) return
        consumedFallbacks.remove(token)
        consumedFallbacks.add(token)
        while (consumedFallbacks.size > MAX_TRACKED_TOKENS) {
            consumedFallbacks.remove(consumedFallbacks.first())
        }
    }

    private fun isTransitionAwakeLocked(): Boolean =
        pendingTransition?.foreground == true || fallback?.waiting != null || replacingTransitions.values.any { !it.registered && it.foreground }

    private fun syncAwakeLocked(): Boolean? {
        val awake = isTransitionAwakeLocked()
        if (awake == lastAwake) return null
        lastAwake = awake
        return awake
    }

    private fun notifyAwake(awakeChange: Boolean?) {
        awakeChange?.let { callbacks.onTransitionAwake(it) }
    }

    private fun transitionTimerId(token: Int): String = "$TIMER_TRANSITION_PREFIX$token"

    private fun firstDrawTimerId(id: Int): String = "$TIMER_FIRST_DRAW_PREFIX$id"

    private fun scheduleFallbackExpiry(token: Int, coverToken: Int) {
        scheduler.cancel(TIMER_FALLBACK_EXPIRE)
        scheduler.schedule(TIMER_FALLBACK_EXPIRE, FALLBACK_EXPIRE_MS) {
            cancelFallback(expectedToken = token, expectedCoverToken = coverToken)
        }
    }

    /** Allocates a fresh positive monotonic token (1, 2, 3, ...). */
    fun allocateToken(): Int = synchronized(this) { nextTokenLocked() }

    /** Allocates a fresh positive monotonic token for a pre-player phone cover (e.g. `VeraStarting.begin`). */
    fun allocateCoverToken(): Int = synchronized(this) {
        val token = nextTokenLocked()
        markCoverTokenLocked(token)
        token
    }

    /** Allocates a token and opens the fallback cover immediately (used for PiP transitions and resume fallback). */
    fun beginFallbackCover(label: String, instant: Boolean = true): Int? {
        val token = allocateCoverToken()
        if (fallbackCover.showCover(token, label, instant)) return token
        synchronized(this) { unmarkCoverTokenLocked(token) }
        return null
    }

    fun isTransitionAwake(): Boolean = synchronized(this) { isTransitionAwakeLocked() }

    fun hasTransition(): Boolean = synchronized(this) { pendingTransition != null }

    fun hasActiveCover(): Boolean = synchronized(this) { pendingTransition != null || replacingTransitions.isNotEmpty() }

    fun hasFallback(token: Int): Boolean = synchronized(this) { token > 0 && fallback?.token == token }

    fun isFallbackCurrent(token: Int): Boolean = synchronized(this) { isFallbackCurrentLocked(token) }

    private fun isFallbackCurrentLocked(token: Int): Boolean =
        fallback?.let { it.token == token && clock.elapsedMs() < it.expiresAtMs } == true

    /** True if [token] is owned by an active in-player transition, a non-expired fallback, or a live phone cover. */
    fun ownsToken(token: Int): Boolean {
        if (token <= 0) return false
        val checkCover = synchronized(this) {
            if (pendingTransition?.token == token) return true
            val fb = fallback
            if (fb != null && fb.token == token) {
                return clock.elapsedMs() < fb.expiresAtMs
            }
            if (token in consumedFallbacks) return false
            true
        }
        return checkCover && fallbackCover.ownsCover(token)
    }

    /** True for a play carrying a positive token that was cancelled, expired, replaced, or already consumed. */
    fun shouldDropPlay(token: Int): Boolean = token > 0 && !ownsToken(token)

    /** True if [token] was backed by a phone cover that is no longer active (user pressed Back or cover expired). */
    fun isCoverCancelled(token: Int): Boolean {
        if (token <= 0) return false
        val tracked = synchronized(this) { token in coverTokens }
        return tracked && !fallbackCover.ownsCover(token)
    }

    fun dismissCover(token: Int, snap: Boolean) {
        if (token <= 0) return
        fallbackCover.dismissCover(token, snap)
        val stillOwned = fallbackCover.ownsCover(token)
        if (!stillOwned) {
            synchronized(this) {
                unmarkCoverTokenLocked(token)
                consumedFallbacks.remove(token)
            }
        }
    }

    /** Updates whether a holding cover activity is in the foreground (stops forcing WebView visibility after Home). */
    fun setTransitionForeground(host: TransitionHost, foreground: Boolean) {
        val awakeChange = synchronized(this) {
            pendingTransition?.takeIf { it.host === host }?.foreground = foreground
            replacingTransitions.values.filter { it.host === host }.forEach { it.foreground = foreground }
            syncAwakeLocked()
        }
        notifyAwake(awakeChange)
    }

    private data class BeginAction(
        val token: Int,
        val previous: PendingTransition?,
        val prevFallback: Fallback?,
        val awakeChange: Boolean?,
    )

    /** Begins an in-player seamless transition hold, arms the 10 s wait timer, and returns its monotonic token. */
    fun beginTransition(host: TransitionHost, foreground: Boolean = true, label: String = DEFAULT_COVER_LABEL): Int {
        val action = synchronized(this) {
            val previous = pendingTransition
            val prevFallback = fallback
            fallback = null
            val token = nextTokenLocked()
            pendingTransition = PendingTransition(token, host, label.ifEmpty { DEFAULT_COVER_LABEL }, foreground)
            BeginAction(token, previous, prevFallback, syncAwakeLocked())
        }
        action.previous?.let { scheduler.cancel(transitionTimerId(it.token)) }
        if (action.prevFallback != null) scheduler.cancel(TIMER_FALLBACK_EXPIRE)
        notifyAwake(action.awakeChange)
        action.prevFallback?.let { notifyFallbackCancelled(it) }
        action.previous?.let {
            callbacks.onCancelNext(it.token)
            if (it.host !== host) it.host.dismissTransition(seamless = true)
        }
        scheduler.schedule(transitionTimerId(action.token), TRANSITION_WAIT_TIMEOUT_MS) {
            fallbackTransition(action.token)
        }
        return action.token
    }

    /** Clears an unstarted transition hold without notifying the page or re-entering dismissTransition. */
    fun abortTransition(token: Int) {
        val (cleared, awakeChange) = synchronized(this) {
            val hit = pendingTransition?.token == token
            if (hit) pendingTransition = null
            hit to syncAwakeLocked()
        }
        if (cleared) scheduler.cancel(transitionTimerId(token))
        notifyAwake(awakeChange)
    }

    /** User pressed Back on the in-player transition cover: clears the hold and tells the page to cancel. */
    fun cancelTransition(token: Int): Boolean {
        val (ok, awakeChange) = synchronized(this) {
            if (pendingTransition?.token != token) return false
            pendingTransition = null
            true to syncAwakeLocked()
        }
        if (!ok) return false
        scheduler.cancel(transitionTimerId(token))
        notifyAwake(awakeChange)
        callbacks.onCancelNext(token)
        return true
    }

    private data class EndAction(
        val pending: PendingTransition?,
        val fallback: Fallback?,
        val awakeChange: Boolean?,
    )

    /** The page ended the transition without opening a next player: dismiss its cover or holding PlayerActivity. */
    fun endTransition(token: Int) {
        if (token <= 0) return
        val action = synchronized(this) {
            val fb = fallback?.takeIf { it.token == token }
            if (fb != null) fallback = null
            val pending = pendingTransition?.takeIf { it.token == token }
            if (pending != null) pendingTransition = null
            EndAction(pending, fb, syncAwakeLocked())
        }
        if (action.pending != null) scheduler.cancel(transitionTimerId(token))
        if (action.fallback != null) scheduler.cancel(TIMER_FALLBACK_EXPIRE)
        notifyAwake(action.awakeChange)
        (action.pending?.host ?: action.fallback?.waiting)?.dismissTransition(seamless = false)
        val coverTok = action.fallback?.takeIf { it.hasCover && it.coverToken > 0 }?.coverToken ?: token
        dismissCover(coverTok, snap = false)
    }

    private data class HandoffAction(
        val handoffToken: Int,
        val host: TransitionHost,
        val supersedesPending: Boolean,
        val awakeChange: Boolean?,
    )

    /** Hands the next stream directly to the foreground holding PlayerActivity so MainActivity never appears. */
    fun handoffToNext(json: String, playToken: Int, playbackId: String = "", startMs: Long = 0L): Boolean {
        val foreignCoverOwned = if (playToken > 0) fallbackCover.ownsCover(playToken) else false
        val ownedAtHandoff = if (playbackId.isNotEmpty()) callbacks.ownsPlayback(playbackId) else false
        val action = synchronized(this) {
            val pending = pendingTransition ?: return false
            if (playToken > 0 && playToken != pending.token && !foreignCoverOwned) return false
            pendingTransition = null
            replacingTransitions[pending.token] = Replacement(
                handoffToken = pending.token,
                host = pending.host,
                label = pending.label,
                json = json,
                playToken = playToken,
                playbackId = playbackId,
                startMs = startMs,
                foreground = pending.foreground,
                ownedAtHandoff = ownedAtHandoff,
            )
            HandoffAction(pending.token, pending.host, playToken != pending.token, syncAwakeLocked())
        }
        scheduler.cancel(transitionTimerId(action.handoffToken))
        notifyAwake(action.awakeChange)
        // An independent playback may use the same window, but supersedes the old page request.
        if (action.supersedesPending) callbacks.onCancelNext(action.handoffToken)
        action.host.launchNext(action.handoffToken, json)
        return true
    }

    /** Cover received [TransitionHost.launchNext] while not resumed/focused: arm the 4 s defer deadline once. */
    fun onHandoffDeferred(handoffToken: Int) {
        val shouldSchedule = synchronized(this) {
            val rep = replacingTransitions[handoffToken] ?: return
            if (rep.started || rep.deferScheduled) return
            rep.deferScheduled = true
            true
        }
        if (shouldSchedule) {
            scheduler.schedule(transitionTimerId(handoffToken), LAUNCH_DEFER_TIMEOUT_MS) {
                onHandoffDeferTimeout(handoffToken)
            }
        }
    }

    private fun onHandoffDeferTimeout(handoffToken: Int) {
        val stillDeferred = synchronized(this) {
            val rep = replacingTransitions[handoffToken]
            rep != null && !rep.started
        }
        if (stillDeferred) fallbackLaunch(handoffToken)
    }

    /** Cover successfully called `startActivity` for the next PlayerActivity: arm the 5 s launch timeout. */
    fun onHandoffLaunchStarted(handoffToken: Int) {
        val active = synchronized(this) {
            val rep = replacingTransitions[handoffToken] ?: return
            rep.started = true
            true
        }
        if (active) {
            scheduler.cancel(transitionTimerId(handoffToken))
            scheduler.schedule(transitionTimerId(handoffToken), HANDOFF_LAUNCH_TIMEOUT_MS) {
                onHandoffLaunchTimeout(handoffToken)
            }
        }
    }

    private enum class LaunchTimeoutOutcome { NONE, FALLBACK, GRACE, SAFETY_DISMISS }

    private data class LaunchTimeoutAction(
        val outcome: LaunchTimeoutOutcome,
        val host: TransitionHost? = null,
        val awakeChange: Boolean? = null,
    )

    private fun onHandoffLaunchTimeout(handoffToken: Int) {
        val action = synchronized(this) {
            val rep = replacingTransitions[handoffToken] ?: return
            when {
                !rep.registered -> LaunchTimeoutAction(LaunchTimeoutOutcome.FALLBACK)
                !rep.registeredGraceUsed -> {
                    rep.registeredGraceUsed = true
                    LaunchTimeoutAction(LaunchTimeoutOutcome.GRACE)
                }
                else -> {
                    // Safety ceiling: replacement registered >10 s ago without calling completeHandoff; dismiss only this cover.
                    replacingTransitions.remove(handoffToken)
                    LaunchTimeoutAction(LaunchTimeoutOutcome.SAFETY_DISMISS, rep.host, syncAwakeLocked())
                }
            }
        }
        when (action.outcome) {
            LaunchTimeoutOutcome.NONE -> Unit
            LaunchTimeoutOutcome.FALLBACK -> fallbackLaunch(handoffToken)
            LaunchTimeoutOutcome.GRACE -> {
                scheduler.schedule(transitionTimerId(handoffToken), HANDOFF_LAUNCH_TIMEOUT_MS) {
                    onHandoffLaunchTimeout(handoffToken)
                }
            }
            LaunchTimeoutOutcome.SAFETY_DISMISS -> {
                notifyAwake(action.awakeChange)
                action.host?.dismissTransition(seamless = true)
            }
        }
    }

    /** Claims a replacement intent once. An intent may arrive after its cover has fallen back or been cancelled. */
    fun registerHandoff(token: Int): Boolean {
        val awakeChange = synchronized(this) {
            val replacement = replacingTransitions[token] ?: return false
            if (replacement.registered) return false
            replacement.registered = true
            syncAwakeLocked()
        }
        notifyAwake(awakeChange)
        return true
    }

    fun handoffRegistered(token: Int): Boolean = synchronized(this) { replacingTransitions[token]?.registered == true }

    /** Called once the incoming PlayerActivity is on screen (or fails early) to finish the outgoing cover behind it. */
    fun completeHandoff(token: Int, seamless: Boolean = true) {
        if (token <= 0) return
        val (old, awakeChange) = synchronized(this) {
            val removed = replacingTransitions.remove(token)
            removed to syncAwakeLocked()
        }
        if (old != null) scheduler.cancel(transitionTimerId(token))
        notifyAwake(awakeChange)
        old?.host?.dismissTransition(seamless)
    }

    /** Cancels an active replacement owned by the outgoing cover (e.g., Back pressed or destroyed before register). */
    fun cancelHandoff(token: Int) {
        if (token <= 0) return
        val (rep, awakeChange) = synchronized(this) {
            val removed = replacingTransitions.remove(token)
            removed to syncAwakeLocked()
        }
        if (rep != null) scheduler.cancel(transitionTimerId(token))
        notifyAwake(awakeChange)
        if (rep != null) {
            if (rep.playbackId.isNotEmpty()) callbacks.closeAbandonedPlayback(rep.playbackId, rep.startMs)
            if (rep.playToken > 0) dismissCover(rep.playToken, snap = false)
        }
    }

    private data class FallbackTransitionPlan(
        val pending: PendingTransition,
        val hasListener: Boolean,
        val awakeChange: Boolean?,
    )

    /** Hands a stalled pending transition back to MainActivity without cancelling JS resolution. */
    fun fallbackTransition(token: Int, label: String? = null): Boolean {
        val hasListener = callbacks.hasListener()
        val plan = synchronized(this) {
            val cur = pendingTransition?.takeIf { it.token == token } ?: return false
            pendingTransition = null
            if (!hasListener) {
                return@synchronized FallbackTransitionPlan(cur, hasListener = false, awakeChange = syncAwakeLocked())
            }
            fallback = Fallback(
                token = token,
                coverToken = token,
                hasCover = false,
                expiresAtMs = clock.elapsedMs() + FALLBACK_EXPIRE_MS,
                waiting = cur.host.takeIf { it.waitsOn },
            )
            FallbackTransitionPlan(cur, hasListener = true, awakeChange = syncAwakeLocked())
        }
        scheduler.cancel(transitionTimerId(token))
        notifyAwake(plan.awakeChange)
        if (!plan.hasListener) {
            callbacks.onCancelNext(token)
            plan.pending.host.dismissTransition(seamless = false)
            return false
        }
        val waitsOn = plan.pending.host.waitsOn
        val shown = !waitsOn && fallbackCover.showCover(token, label ?: plan.pending.label, instant = true)
        var stillCurrent = false
        synchronized(this) {
            val fb = fallback
            if (fb != null && fb.token == token) {
                stillCurrent = true
                if (shown) {
                    fallback = fb.copy(hasCover = true)
                    markCoverTokenLocked(token)
                } else {
                    fallback = fb.copy(coverToken = 0, hasCover = false)
                }
            }
        }
        if (!stillCurrent) {
            if (shown) fallbackCover.dismissCover(token, snap = false)
            plan.pending.host.dismissTransition(seamless = false)
            return false
        }
        scheduleFallbackExpiry(token, if (shown) token else 0)
        plan.pending.host.dismissTransition(seamless = shown || waitsOn)
        return true
    }

    private data class FallbackLaunchSnapshot(
        val rep: Replacement,
        val json: String,
        val rawToken: Int,
    )

    private data class FallbackLaunchPlan(
        val proceed: Boolean,
        val coverCandidate: Int,
        val awakeChange: Boolean?,
    )

    /** Hands a ready next-player launch back to MainActivity when the cover could not launch it in time. */
    fun fallbackLaunch(token: Int, json: String? = null, label: String? = null): Boolean {
        val snapshot = synchronized(this) {
            val rep = replacingTransitions[token] ?: return false
            if (rep.registered) return false
            val effectiveJson = json ?: rep.json
            val rawToken = if (json != null) parsePlayToken(json) else rep.playToken
            FallbackLaunchSnapshot(rep, effectiveJson, rawToken)
        }
        val rep = snapshot.rep
        val effectiveJson = snapshot.json
        val rawToken = snapshot.rawToken

        val hasListener = callbacks.hasListener()
        val aborted = (rep.ownedAtHandoff && !callbacks.ownsPlayback(rep.playbackId)) ||
            (rep.playbackId.isNotEmpty() && callbacks.takeQueuedClose(rep.playbackId)) ||
            isCoverCancelled(rawToken)

        val plan = synchronized(this) {
            val current = replacingTransitions[token] ?: return false
            if (current.registered) return false
            replacingTransitions.remove(token)
            if (aborted || !hasListener) {
                return@synchronized FallbackLaunchPlan(proceed = false, coverCandidate = 0, awakeChange = syncAwakeLocked())
            }
            val coverCandidate = if (rawToken > 0) rawToken else nextTokenLocked()
            fallback = Fallback(
                token = rawToken,
                coverToken = coverCandidate,
                hasCover = false,
                expiresAtMs = clock.elapsedMs() + FALLBACK_EXPIRE_MS,
            )
            FallbackLaunchPlan(proceed = true, coverCandidate = coverCandidate, awakeChange = syncAwakeLocked())
        }
        scheduler.cancel(transitionTimerId(token))
        notifyAwake(plan.awakeChange)
        if (!plan.proceed) {
            if (rawToken > 0) dismissCover(rawToken, snap = false)
            if (rep.playbackId.isNotEmpty()) callbacks.closeAbandonedPlayback(rep.playbackId, rep.startMs)
            rep.host.dismissTransition(seamless = false)
            return false
        }
        val alreadyOwned = rawToken > 0 && fallbackCover.ownsCover(rawToken)
        val newlyShown = !alreadyOwned && fallbackCover.showCover(plan.coverCandidate, label ?: rep.label, instant = true)
        val shown = alreadyOwned || newlyShown
        var stillCurrent = false
        synchronized(this) {
            val fb = fallback
            if (fb != null && fb.token == rawToken && fb.coverToken == plan.coverCandidate) {
                stillCurrent = true
                if (shown) {
                    fallback = fb.copy(hasCover = true)
                    markCoverTokenLocked(plan.coverCandidate)
                } else {
                    fallback = fb.copy(coverToken = 0, hasCover = false)
                }
            }
        }
        if (!stillCurrent) {
            if (newlyShown) fallbackCover.dismissCover(plan.coverCandidate, snap = false)
            rep.host.dismissTransition(seamless = false)
            return false
        }
        scheduleFallbackExpiry(rawToken, if (shown) plan.coverCandidate else 0)
        rep.host.dismissTransition(seamless = shown)
        callbacks.onFallbackLaunch(effectiveJson)
        return true
    }

    /**
     * Dismisses lingering in-player covers when a new play arrives at MainActivity,
     * arming a fallback cover first so MainActivity can resume immediately without flashing underneath.
     */
    fun takeOverLingeringCover(rawToken: Int, label: String = DEFAULT_COVER_LABEL) {
        val alreadyFallback = synchronized(this) { rawToken > 0 && fallback?.token == rawToken }
        if (!alreadyFallback) {
            val alreadyOwned = rawToken > 0 && fallbackCover.ownsCover(rawToken)
            val coverCandidate = if (rawToken > 0) rawToken else allocateToken()
            val newlyShown = !alreadyOwned && fallbackCover.showCover(coverCandidate, label, instant = true)
            val shown = alreadyOwned || newlyShown
            synchronized(this) {
                fallback = Fallback(
                    token = rawToken,
                    coverToken = if (shown) coverCandidate else 0,
                    hasCover = shown,
                    expiresAtMs = clock.elapsedMs() + FALLBACK_EXPIRE_MS,
                )
                if (shown) markCoverTokenLocked(coverCandidate)
            }
            scheduleFallbackExpiry(rawToken, if (shown) coverCandidate else 0)
        }
        dismissAllTransitions(seamless = true, keepToken = rawToken)
    }

    /**
     * Consumes the active fallback for a play carrying [token].
     * Returns the starting cover token to pass to `PlayerActivity` (same [token] when > 0, or the cover's token
     * when [token] == 0). Marks positive fallback tokens as consumed so duplicate late plays are dropped.
     */
    fun consumeFallbackForPlay(token: Int): Int {
        var awakeChange: Boolean? = null
        val (consumed, resultToken) = synchronized(this) {
            val fb = fallback ?: return token
            if (fb.token == token) {
                fallback = null
                if (token > 0) markConsumedFallbackLocked(token)
                awakeChange = syncAwakeLocked()
                val out = if (fb.hasCover && fb.coverToken > 0) fb.coverToken else token
                true to out
            } else {
                false to token
            }
        }
        if (consumed) scheduler.cancel(TIMER_FALLBACK_EXPIRE)
        notifyAwake(awakeChange)
        return resultToken
    }

    /** Cancels an active fallback transition (e.g., Back on TV, fallback expiry, or new independent play). */
    fun cancelFallback(expectedToken: Int? = null, expectedCoverToken: Int? = null): Boolean {
        val (fb, awakeChange) = synchronized(this) {
            val cur = fallback ?: return false
            if (expectedToken != null && cur.token != expectedToken) return false
            if (expectedCoverToken != null && cur.coverToken != expectedCoverToken) return false
            fallback = null
            cur to syncAwakeLocked()
        }
        scheduler.cancel(TIMER_FALLBACK_EXPIRE)
        notifyAwake(awakeChange)
        notifyFallbackCancelled(fb)
        return true
    }

    /** Back on MainActivity: cancels an active phone cover first, otherwise any active TV fallback. */
    fun cancelActiveFallbackOrCover(): Boolean {
        if (fallbackCover.cancelCurrent()) return true
        // (Vera: what a TV waits for is called off on the TV's own screen, not by going back in the app)
        if (synchronized(this) { fallback?.waiting != null }) return false
        return cancelFallback()
    }

    /** Invoked by the phone cover (`VeraStarting.onCancel`) when the user backs out or its UI failsafe expires. */
    fun onFallbackCoverCancelled(token: Int) {
        if (token <= 0) return
        val matched = synchronized(this) {
            val cur = fallback
            if (cur != null && (cur.coverToken == token || cur.token == token)) {
                fallback = null
                cur
            } else {
                null
            }
        }
        if (matched != null) {
            scheduler.cancel(TIMER_FALLBACK_EXPIRE)
            if (matched.token > 0) callbacks.onCancelNext(matched.token)
            callbacks.onFallbackCancelled(matched.token)
        } else {
            callbacks.onCancelNext(token)
        }
    }

    private fun notifyFallbackCancelled(fb: Fallback) {
        if (fb.hasCover && fb.coverToken > 0) {
            dismissCover(fb.coverToken, snap = false)
        }
        if (fb.token > 0) callbacks.onCancelNext(fb.token)
        callbacks.onFallbackCancelled(fb.token)
        fb.waiting?.dismissTransition(seamless = false)
    }

    private data class DismissAllAction(
        val cancelledToken: Int,
        val hosts: List<TransitionHost>,
        val timerIds: List<String>,
        val awakeChange: Boolean?,
    )

    /** Dismisses every lingering in-player cover so MainActivity can resume immediately without parking a launch. */
    fun dismissAllTransitions(seamless: Boolean = false, keepToken: Int = 0) {
        val action = synchronized(this) {
            val pending = pendingTransition
            pendingTransition = null
            val hosts = LinkedHashSet<TransitionHost>()
            val timerIds = mutableListOf<String>()
            if (pending != null) {
                hosts.add(pending.host)
                timerIds.add(transitionTimerId(pending.token))
            }
            replacingTransitions.forEach { (tok, rep) ->
                hosts.add(rep.host)
                timerIds.add(transitionTimerId(tok))
            }
            replacingTransitions.clear()
            val cancelTok = pending?.token?.takeIf { it != keepToken } ?: 0
            DismissAllAction(cancelTok, hosts.toList(), timerIds, syncAwakeLocked())
        }
        action.timerIds.forEach { scheduler.cancel(it) }
        notifyAwake(action.awakeChange)
        if (action.cancelledToken > 0) callbacks.onCancelNext(action.cancelledToken)
        action.hosts.forEach { it.dismissTransition(seamless) }
    }

    private data class PageGoneAction(
        val fallback: Fallback?,
        val hosts: List<TransitionHost>,
        val timerIds: List<String>,
        val abandoned: List<Replacement>,
        val awakeChange: Boolean?,
    )

    /** The page process is gone, so there is no request left to resolve waiting covers. Registered handoffs survive. */
    fun pageGone() {
        val action = synchronized(this) {
            val fb = fallback
            fallback = null
            activeMainLaunchPlaybackId = null
            val hosts = LinkedHashSet<TransitionHost>()
            val timerIds = mutableListOf<String>()
            val abandoned = mutableListOf<Replacement>()
            fb?.waiting?.let(hosts::add)
            pendingTransition?.let {
                hosts.add(it.host)
                timerIds.add(transitionTimerId(it.token))
            }
            pendingTransition = null
            replacingTransitions.entries.removeAll { (tok, rep) ->
                if (!rep.registered) {
                    hosts.add(rep.host)
                    timerIds.add(transitionTimerId(tok))
                    abandoned.add(rep)
                    true
                } else {
                    false
                }
            }
            PageGoneAction(fb, hosts.toList(), timerIds, abandoned, syncAwakeLocked())
        }
        scheduler.cancel(TIMER_FALLBACK_EXPIRE)
        scheduler.cancel(TIMER_MAIN_LAUNCH)
        action.timerIds.forEach { scheduler.cancel(it) }
        notifyAwake(action.awakeChange)
        action.fallback?.takeIf { it.hasCover && it.coverToken > 0 }?.let { dismissCover(it.coverToken, snap = false) }
        action.abandoned.forEach { rep ->
            if (rep.playbackId.isNotEmpty()) callbacks.closeAbandonedPlayback(rep.playbackId, rep.startMs)
            if (rep.playToken > 0) dismissCover(rep.playToken, snap = false)
        }
        action.hosts.forEach { it.dismissTransition(seamless = false) }
    }

    private data class DetachAction(
        val pending: PendingTransition?,
        val timerIds: List<String>,
        val awakeChange: Boolean?,
    )

    /** Detaches a destroyed PlayerActivity so it can never leak; cancels its pending hold if still active. */
    fun detachTransition(host: TransitionHost) {
        val action = synchronized(this) {
            val pending = pendingTransition?.takeIf { it.host === host }
            val timerIds = mutableListOf<String>()
            if (pending != null) {
                pendingTransition = null
                timerIds.add(transitionTimerId(pending.token))
            }
            replacingTransitions.entries.removeAll { (tok, rep) ->
                if (rep.host === host) {
                    timerIds.add(transitionTimerId(tok))
                    true
                } else {
                    false
                }
            }
            DetachAction(pending, timerIds, syncAwakeLocked())
        }
        action.timerIds.forEach { scheduler.cancel(it) }
        notifyAwake(action.awakeChange)
        action.pending?.let { callbacks.onCancelNext(it.token) }
    }

    /** Arms MainActivity's 10 s player launch deadline (cancelled once [onPlayerRegistered] or [onPlayerShown] arrives). */
    fun armMainLaunchTimeout(playbackId: String, json: String, startingToken: Int, onTimeout: () -> Unit) {
        synchronized(this) { activeMainLaunchPlaybackId = playbackId }
        scheduler.cancel(TIMER_MAIN_LAUNCH)
        scheduler.schedule(TIMER_MAIN_LAUNCH, MAIN_LAUNCH_TIMEOUT_MS) {
            val stillWaiting = synchronized(this) {
                if (activeMainLaunchPlaybackId != playbackId) return@synchronized false
                activeMainLaunchPlaybackId = null
                true
            }
            if (stillWaiting && callbacks.isPlaybackActive(json) && !callbacks.isPlayerActive(playbackId)) {
                dismissCover(startingToken, snap = false)
                onTimeout()
            }
        }
    }

    /** Cancels MainActivity's pending player launch timeout. */
    fun cancelMainLaunchTimeout(playbackId: String? = null) {
        val shouldCancel = synchronized(this) {
            if (playbackId != null && activeMainLaunchPlaybackId != playbackId) return@synchronized false
            activeMainLaunchPlaybackId = null
            true
        }
        if (shouldCancel) scheduler.cancel(TIMER_MAIN_LAUNCH)
    }

    /** Notifies the coordinator that a PlayerActivity took ownership of [playbackId]. */
    fun onPlayerRegistered(playbackId: String) {
        cancelMainLaunchTimeout(playbackId.ifEmpty { null })
    }

    /** Arms PlayerActivity's 5 s first-draw deadline while resumed and focused (or in split-screen). */
    fun armFirstDrawTimeout(watchKey: Any, canWait: () -> Boolean, onTimeout: () -> Unit) {
        val (prevId, id) = synchronized(this) {
            val prev = activeFirstDrawKeys[watchKey]
            val next = if (firstDrawSeq == Int.MAX_VALUE) { firstDrawSeq = 1; 1 } else ++firstDrawSeq
            activeFirstDrawKeys[watchKey] = next
            prev to next
        }
        if (prevId != null) scheduler.cancel(firstDrawTimerId(prevId))
        val timerId = firstDrawTimerId(id)
        scheduler.schedule(timerId, FIRST_DRAW_TIMEOUT_MS) {
            val active = synchronized(this) {
                if (activeFirstDrawKeys[watchKey] == id) {
                    activeFirstDrawKeys.remove(watchKey)
                    true
                } else {
                    false
                }
            }
            if (active && canWait()) onTimeout()
        }
    }

    /** Cancels PlayerActivity's first-draw deadline (onPause, finishWith, onDestroy, or first draw). */
    fun pauseFirstDrawTimeout(watchKey: Any) {
        val id = synchronized(this) { activeFirstDrawKeys.remove(watchKey) } ?: return
        scheduler.cancel(firstDrawTimerId(id))
    }

    /** PlayerActivity drew its first frame: cancels timers, dismisses outgoing/phone covers, and notifies JS. */
    fun onPlayerShown(watchKey: Any, incomingHandoffToken: Int, startingToken: Int, playbackId: String) {
        pauseFirstDrawTimeout(watchKey)
        cancelMainLaunchTimeout(playbackId.ifEmpty { null })
        completeHandoff(incomingHandoffToken, seamless = true)
        dismissCover(startingToken, snap = true)
        if (playbackId.isNotEmpty() && callbacks.ownsPlayback(playbackId)) {
            callbacks.onPlayerShown(playbackId)
        }
    }

    internal fun reset() {
        val timerIds = synchronized(this) {
            val ids = mutableListOf<String>()
            pendingTransition?.let { ids.add(transitionTimerId(it.token)) }
            replacingTransitions.keys.forEach { ids.add(transitionTimerId(it)) }
            activeFirstDrawKeys.values.forEach { ids.add(firstDrawTimerId(it)) }
            tokenSeq = 0
            firstDrawSeq = 0
            pendingTransition = null
            replacingTransitions.clear()
            fallback = null
            lastAwake = false
            activeMainLaunchPlaybackId = null
            activeFirstDrawKeys.clear()
            coverTokens.clear()
            consumedFallbacks.clear()
            ids
        }
        scheduler.cancel(TIMER_FALLBACK_EXPIRE)
        scheduler.cancel(TIMER_MAIN_LAUNCH)
        timerIds.forEach { scheduler.cancel(it) }
    }

    companion object {
        const val TRANSITION_WAIT_TIMEOUT_MS = 10_000L
        const val LAUNCH_DEFER_TIMEOUT_MS = 4_000L
        const val HANDOFF_LAUNCH_TIMEOUT_MS = 5_000L
        const val MAIN_LAUNCH_TIMEOUT_MS = 10_000L
        const val FIRST_DRAW_TIMEOUT_MS = 5_000L
        const val FALLBACK_EXPIRE_MS = 25_000L

        const val DEFAULT_COVER_LABEL = "Starting playback…"

        internal const val TIMER_TRANSITION_PREFIX = "transition:"
        internal const val TIMER_FALLBACK_EXPIRE = "fallback:expire"
        internal const val TIMER_MAIN_LAUNCH = "main:launch"
        internal const val TIMER_FIRST_DRAW_PREFIX = "player:firstDraw:"
        private const val MAX_TRACKED_TOKENS = 64
    }
}
