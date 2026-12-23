package com.notdxbi.dxbi.tv.phone

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** Whether the app takes a `ctx` snapshot, and whether a sign-out is still held: see [heldSignOut] */
internal data class HeldSignOut(val take: Boolean, val held: Boolean)

/**
 * A `ctx` snapshot while a sign-out may still be on its way to the page ([held]): a signed-in one is the account being
 * signed out, so it isn't taken (mirrors `heldSignOut` in `vera/proofs/AccountWatchSpec.lean`).
 */
internal fun heldSignOut(held: Boolean, signedIn: Boolean): HeldSignOut =
    if (held && signedIn) HeldSignOut(take = false, held = true) else HeldSignOut(take = true, held = false)

/**
 * Vera (REV 230): a sign-out Stremio's page hasn't confirmed yet. One tapped while the page was still starting never
 * reached it, and the account came back by itself. It is asked for again until the page says no one is signed in;
 * [heldBefore] carries it over a restart.
 */
internal class VeraSignOut(
    private val scope: CoroutineScope,
    private val pageReady: StateFlow<Boolean>,
    heldBefore: Boolean,
    private val retryMs: Long = 10_000,
    private val askPage: suspend () -> Unit,
    private val confirmed: () -> Unit,
) {
    private val held = MutableStateFlow(heldBefore)
    private var job: Job? = null

    /** The page hasn't said yet that no one is signed in */
    val waiting: Boolean get() = held.value

    fun begin() { held.value = true }

    /** Whether the app takes this snapshot of the account */
    fun takes(signedIn: Boolean): Boolean {
        val step = heldSignOut(held.value, signedIn)
        held.value = step.held
        return step.take
    }

    /** Carries the sign-out through, once at a time: done when the page confirmed it and [confirmed] ran */
    @Synchronized
    fun finish(): Job = job?.takeIf { it.isActive } ?: scope.launch {
        while (held.value) {
            pageReady.first { it }
            askPage()
            withTimeoutOrNull(retryMs) { held.first { !it } }
        }
        confirmed()
    }.also { job = it }

    /** Waits for a sign-out still on its way; false when the page hasn't finished it within [ms] */
    suspend fun settled(ms: Long = 20_000): Boolean {
        val running = synchronized(this) { job?.isActive == true }
        if (!held.value && !running) return true
        return withTimeoutOrNull(ms) { finish().join() } != null
    }
}
