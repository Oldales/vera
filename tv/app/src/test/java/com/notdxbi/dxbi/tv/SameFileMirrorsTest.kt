package com.notdxbi.dxbi.tv

import androidx.media3.common.PlaybackException
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SameFileMirrorsTest {
    private fun streamWith(
        hash: String = "#/player/primary/a/m/series/tt99999901/tt99999901:1:1",
        next: List<String> = emptyList(),
        mirrors: List<String> = emptyList(),
        tried: List<String> = emptyList(),
    ): JSONObject = JSONObject()
        .put("hash", hash)
        .put("veraNext", JSONArray(next))
        .put("veraMirrors", JSONArray(mirrors))
        .put("veraTried", JSONArray(tried))

    @Test
    fun `mirror counts as retry candidate only for Class A errors`() {
        val s = streamWith(mirrors = listOf("#/player/mirror1/b/m/series/tt99999901/tt99999901:1:1"))
        assertTrue(PlayerActivity.veraHasRetryCandidate(s, PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS))
        assertTrue(PlayerActivity.veraHasRetryCandidate(s, PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND))
        assertTrue(PlayerActivity.veraHasRetryCandidate(s, PlaybackException.ERROR_CODE_IO_INVALID_HTTP_CONTENT_TYPE))
        assertTrue(PlayerActivity.veraHasRetryCandidate(s, PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED))
        assertTrue(PlayerActivity.veraHasRetryCandidate(s, PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT))

        assertFalse(PlayerActivity.veraHasSpare(s))
        assertFalse(PlayerActivity.veraHasRetryCandidate(s, PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED))
        assertFalse(PlayerActivity.veraHasRetryCandidate(s, PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED))
        assertFalse(PlayerActivity.veraHasRetryCandidate(s, PlaybackException.ERROR_CODE_DECODING_FAILED))
        assertFalse(PlayerActivity.veraHasRetryCandidate(s, PlaybackException.ERROR_CODE_AUDIO_TRACK_INIT_FAILED))
    }

    @Test
    fun `tried mirror is no longer a retry candidate`() {
        val m = "#/player/mirror1/b/m/series/tt99999901/tt99999901:1:1"
        val s = streamWith(mirrors = listOf(m), tried = listOf(m))
        assertFalse(PlayerActivity.veraHasRetryCandidate(s, PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS))
    }

    @Test
    fun `distinct spare in veraNext still counts for decoder and parsing errors`() {
        val s = streamWith(next = listOf("#/player/spare1/c/m/series/tt99999901/tt99999901:1:1"))
        assertTrue(PlayerActivity.veraHasSpare(s))
        assertTrue(PlayerActivity.veraHasRetryCandidate(s, PlaybackException.ERROR_CODE_DECODING_FAILED))
        assertTrue(PlayerActivity.veraHasRetryCandidate(s, PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED))
    }
}
