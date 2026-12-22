package com.notdxbi.dxbi.tv.phone.ui.home

/**
 * When Home says "Couldn't reach your addons" (main quest phase 1, audit #12) instead of loading rows forever:
 * every addon row has failed, or [WAIT_MS] passed with nothing loaded. Mirrors `vera/proofs/HomeFailureSpec.lean`
 * (`VeraHomeFailureTest` checks the same theorems).
 *
 * [State.armed]: an all-failed answer counts. Try again ([retry]) disarms it, so the rows' old Err states don't bring the
 * message straight back; it arms again once a fresh answer is not all-failed ([observe]), or [WAIT_MS] after the retry.
 */
internal object HomeFailure {
    const val WAIT_MS = 15_000L

    data class State(val armed: Boolean, val since: Long)

    /** Home opens (or the viewer changes) at [now] */
    fun start(now: Long) = State(armed = true, since = now)

    /** The rows changed: a not-all-failed answer arms the all-failed rule again */
    fun observe(s: State, allFailed: Boolean): State = if (allFailed) s else s.copy(armed = true)

    /** Try again at [now]: back to the loading rows, the 15 s counted from here */
    fun retry(now: Long) = State(armed = false, since = now)

    /** The message shows: nothing loaded, and either 15 s passed or a counted all-failed answer */
    fun shows(s: State, now: Long, allFailed: Boolean, anyLoaded: Boolean): Boolean =
        !anyLoaded && (s.since + WAIT_MS <= now || (s.armed && allFailed))
}
