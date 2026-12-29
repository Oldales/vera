package com.notdxbi.dxbi.tv

import androidx.media3.common.PlaybackException
import com.notdxbi.dxbi.tv.playback.VeraMediaGuard
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

/** StreamRetrySpec.lean, section 8 (androidRetryCode): when the page hears that only this stream's server is gone */
class SameFileMirrorsTest {
    private val failed = PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED
    private val timedOut = PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT
    private val mirror = "#/player/mirror1/b/m/series/tt99999901/tt99999901:1:1"

    private fun stream(
        mirrors: List<String> = listOf(mirror),
        next: List<String> = emptyList(),
        tried: List<String> = emptyList(),
    ): JSONObject = JSONObject()
        .put("hash", "#/player/primary/a/m/series/tt99999901/tt99999901:1:1")
        .put("veraNext", JSONArray(next))
        .put("veraMirrors", JSONArray(mirrors))
        .put("veraTried", JSONArray(tried))

    private fun gone(stream: JSONObject, code: Int, online: Boolean, cause: Throwable? = IOException("connection refused")) =
        PlayerActivity.veraServerGone(stream, code, cause, online)

    @Test
    fun `a server that can't be reached is told while online with a mirror left`() {
        assertTrue(gone(stream(), failed, online = true))
        assertTrue(gone(stream(), timedOut, online = true))
    }

    @Test
    fun `without internet nothing is told`() {
        assertFalse(gone(stream(), failed, online = false))
        assertFalse(gone(stream(), timedOut, online = false))
    }

    @Test
    fun `without a mirror left it closes as before, whatever other copies there are`() {
        assertFalse(gone(stream(mirrors = emptyList(), next = listOf("#/player/spare/c")), failed, online = true))
        assertFalse(gone(stream(tried = listOf("$mirror?from=1")), failed, online = true))
        assertFalse(gone(JSONObject().put("hash", "#/player/primary"), failed, online = true))
    }

    @Test
    fun `a request Vera stopped itself is no server's failure`() {
        val blocked = IOException("source error", VeraMediaGuard.Blocked())
        assertFalse(gone(stream(), failed, online = true, cause = blocked))
    }

    @Test
    fun `other failures aren't a lost server, and a mirror is no spare`() {
        for (code in listOf(
            PlaybackException.ERROR_CODE_IO_UNSPECIFIED, PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED,
            PlaybackException.ERROR_CODE_DECODING_FAILED, PlaybackException.ERROR_CODE_AUDIO_TRACK_INIT_FAILED,
        )) assertFalse("$code", gone(stream(), code, online = true))
        assertFalse(PlayerActivity.veraHasSpare(stream()))
        assertTrue(PlayerActivity.veraHasSpare(stream(next = listOf("#/player/spare/c"))))
        // (the names the page knows them by: isMirrorRetryCode)
        assertEquals("ERROR_CODE_IO_NETWORK_CONNECTION_FAILED", PlaybackException.getErrorCodeName(failed))
        assertEquals("ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT", PlaybackException.getErrorCodeName(timedOut))
    }
}
