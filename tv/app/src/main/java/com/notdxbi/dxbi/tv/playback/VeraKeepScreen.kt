package com.notdxbi.dxbi.tv.playback

/** Vera: how long a party's own pause keeps a phone's screen on: the host waits 25 s for someone still loading */
internal const val PARTY_WAIT_MS = 60_000L

/**
 * Vera: whether the player keeps the screen on. A TV always does, as before. A phone only while the video plays or
 * loads, in the small window too: paused, ended, stopped or handed to a cast, it sleeps as in any other app.
 * [starting]: no video yet, or the next one on its way. [reconnecting]: waiting for the network to come back.
 * [partyWaiting]: the watch party paused it a moment ago ([PARTY_WAIT_MS]), for friends who are still loading.
 */
internal fun veraKeepScreenOn(
    phone: Boolean,
    closed: Boolean,
    starting: Boolean,
    playWhenReady: Boolean,
    loadingOrReady: Boolean,
    reconnecting: Boolean = false,
    partyWaiting: Boolean = false,
): Boolean = when {
    !phone -> true
    starting -> true
    closed -> false
    else -> (loadingOrReady || reconnecting) && (playWhenReady || partyWaiting)
}
