package com.notdxbi.dxbi.tv.diagnostics

/**
 * Vera (REV 148): the hidden Stremio page moved from web.stremio.com to Vera's own copy (Track B,
 * [MainActivity.STREMIO_HOST]). A WebView keeps sign-ins per address, so whoever was signed in is signed out once
 * after updating. This decides when to say why. Pure (no Android) so it's unit-tested (VeraHostMoveTest).
 *
 * What's stored: the page address the last launch used ([State.host]) and whether a notice is still due
 * ([State.notice]). Builds before REV 148 stored nothing: no address counts as a different one (they loaded
 * web.stremio.com).
 */
object VeraHostMove {
    data class State(val host: String, val notice: Boolean)

    /**
     * At start: a notice is due when it was already due, or when the address changed since the last launch and an
     * account was signed in before it. A fresh install has nobody signed in, so it never gets one. The address
     * is stored as the current one either way, so the same move never raises it twice.
     */
    fun atStart(storedHost: String?, currentHost: String, signedInBefore: Boolean, noticeDue: Boolean): State =
        State(currentHost, noticeDue || (storedHost != currentHost && signedInBefore))

    /** Signed in again, chose to go on without an account, signed out, or (TV) the notice was shown: nothing is due */
    fun settled(state: State): State = state.copy(notice = false)
}
