package com.notdxbi.dxbi.tv.playback

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** When the player keeps a phone's screen on; a TV's always is */
class VeraKeepScreenTest {
    private fun phone(
        playWhenReady: Boolean,
        loadingOrReady: Boolean,
        closed: Boolean = false,
        starting: Boolean = false,
        reconnecting: Boolean = false,
        partyWaiting: Boolean = false,
    ) = veraKeepScreenOn(true, closed, starting, playWhenReady, loadingOrReady, reconnecting, partyWaiting)

    @Test
    fun `on while it plays or loads, and while the next one is on its way`() {
        assertTrue(phone(playWhenReady = true, loadingOrReady = true))
        assertTrue(phone(playWhenReady = false, loadingOrReady = false, starting = true))
        assertTrue(phone(playWhenReady = false, loadingOrReady = false, starting = true, closed = true))
    }

    @Test
    fun `off when paused, ended or closed`() {
        assertFalse(phone(playWhenReady = false, loadingOrReady = true))
        assertFalse(phone(playWhenReady = true, loadingOrReady = false))
        assertFalse(phone(playWhenReady = true, loadingOrReady = true, closed = true))
    }

    @Test
    fun `on while it waits for the network, unless it was paused`() {
        assertTrue(phone(playWhenReady = true, loadingOrReady = false, reconnecting = true))
        assertFalse(phone(playWhenReady = false, loadingOrReady = false, reconnecting = true))
    }

    @Test
    fun `on while a party waits for friends, not once the video ended`() {
        assertTrue(phone(playWhenReady = false, loadingOrReady = true, partyWaiting = true))
        assertFalse(phone(playWhenReady = false, loadingOrReady = false, partyWaiting = true))
    }

    @Test
    fun `a TV keeps it on in every state`() {
        for (closed in listOf(false, true)) for (play in listOf(false, true)) for (ready in listOf(false, true))
            assertTrue(veraKeepScreenOn(phone = false, closed = closed, starting = false, playWhenReady = play, loadingOrReady = ready))
    }
}
