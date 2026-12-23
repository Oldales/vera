package com.notdxbi.dxbi.tv

import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** Another app's answer after Android closed Vera while it played */
class ExternalPlayerRestartTest {
    private val stream = JSONObject()
        .put("playbackId", "p1").put("hash", "#/player/x").put("viewer", "v1").put("videoId", "tt1:1:2").put("veraTitle", "tt1")
        .put("url", "https://example.com/a?token=secret").put("headers", JSONObject().put("Authorization", "secret"))
    private val saved = ExternalPlayer.forLater(stream.toString())
    private fun at(ms: Long, ended: Boolean = false) = ExternalPlayer.Result(ms, 3_600_000, ended)

    @Before
    fun setUp() {
        PlaybackBus.reset()
        PlaybackBus.clock = { 0L }
    }

    @After
    fun tearDown() = PlaybackBus.reset()

    @Test
    fun `its place is kept for the viewer and episode that were playing, once`() {
        assertTrue(ExternalPlayer.closedAfterRestart(saved, at(600_000)))
        val close = JSONObject(PlaybackBus.takePendingClose()!!)
        assertEquals(600_000L, close.getLong("timeMs"))
        assertEquals(3_600_000L, close.getLong("durationMs"))
        assertEquals("v1", close.getString("viewer"))
        assertEquals("tt1:1:2", close.getString("videoId"))
        assertEquals("#/player/x", close.getString("hash"))
        assertNull(PlaybackBus.takePendingClose())
        assertNull(PlaybackBus.activePlayback)
    }

    @Test
    fun `no address or headers are saved`() {
        assertFalse(saved.contains("secret"))
    }

    @Test
    fun `an answer with no place says nothing, one that reached the end does`() {
        assertFalse(ExternalPlayer.closedAfterRestart(saved, at(0)))
        assertNull(PlaybackBus.takePendingClose())
        assertTrue(ExternalPlayer.closedAfterRestart(saved, at(0, ended = true)))
    }

    @Test
    fun `nothing saved, or not from a player page, keeps nothing`() {
        assertFalse(ExternalPlayer.closedAfterRestart(null, at(600_000)))
        assertFalse(ExternalPlayer.closedAfterRestart(JSONObject(saved).put("hash", "#/detail/x").toString(), at(600_000)))
        assertNull(PlaybackBus.takePendingClose())
    }

    @Test
    fun `what plays by now is left alone`() {
        val now = JSONObject().put("playbackId", "p2").put("hash", "#/player/y").toString()
        PlaybackBus.started(now)
        assertFalse(ExternalPlayer.closedAfterRestart(saved, at(600_000)))
        assertEquals(now, PlaybackBus.activePlayback)
    }
}
