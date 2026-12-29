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

    private fun error(code: Int, cause: Throwable? = IOException("connection refused")) = PlaybackException("failed", cause, code)

    @Test
    fun `a server that can't be reached is told while online with a mirror left`() {
        assertTrue(PlayerActivity.veraServerGone(stream(), error(failed), online = true))
        assertTrue(PlayerActivity.veraServerGone(stream(), error(timedOut), online = true))
    }

    @Test
    fun `without internet nothing is told`() {
        assertFalse(PlayerActivity.veraServerGone(stream(), error(failed), online = false))
        assertFalse(PlayerActivity.veraServerGone(stream(), error(timedOut), online = false))
    }

    @Test
    fun `without a mirror left it closes as before, whatever other copies there are`() {
        assertFalse(PlayerActivity.veraServerGone(stream(mirrors = emptyList(), next = listOf("#/player/spare/c")), error(failed), online = true))
        assertFalse(PlayerActivity.veraServerGone(stream(tried = listOf("$mirror?from=1")), error(failed), online = true))
        assertFalse(PlayerActivity.veraServerGone(JSONObject().put("hash", "#/player/primary"), error(failed), online = true))
    }

    @Test
    fun `a request Vera stopped itself is no server's failure`() {
        val blocked = IOException("source error", VeraMediaGuard.Blocked())
        assertFalse(PlayerActivity.veraServerGone(stream(), error(failed, blocked), online = true))
    }

    @Test
    fun `other failures aren't a lost server, and a mirror is no spare`() {
        for (code in listOf(
            PlaybackException.ERROR_CODE_IO_UNSPECIFIED, PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED,
            PlaybackException.ERROR_CODE_DECODING_FAILED, PlaybackException.ERROR_CODE_AUDIO_TRACK_INIT_FAILED,
        )) assertFalse("$code", PlayerActivity.veraServerGone(stream(), error(code), online = true))
        assertFalse(PlayerActivity.veraHasSpare(stream()))
        assertTrue(PlayerActivity.veraHasSpare(stream(next = listOf("#/player/spare/c"))))
        assertEquals("ERROR_CODE_IO_NETWORK_CONNECTION_FAILED", error(failed).errorCodeName)
    }
}
