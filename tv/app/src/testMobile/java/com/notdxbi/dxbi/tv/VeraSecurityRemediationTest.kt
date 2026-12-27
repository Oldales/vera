package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved
import com.notdxbi.dxbi.tv.phone.ui.settings.veraCanEditProfiles
import com.notdxbi.dxbi.tv.phone.ui.settings.veraCanEditStremioPin
import com.notdxbi.dxbi.tv.phone.ui.settings.veraCanShowAddProfile
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import okio.BufferedSource
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files

class VeraSecurityRemediationTest {

    // ---- Item 3: VeraSaved offline pin-locked / kids policy ----

    private fun profile(
        id: String,
        kids: Int = 0,
        pinToOpen: Boolean = false,
        stremioPin: Boolean = false,
    ) = JSONObject()
        .put("id", id)
        .put("kids", kids)
        .put("pinToOpen", pinToOpen)
        .put("stremioPin", stremioPin)

    private fun profilesJson(
        current: String,
        mustChoose: Boolean = false,
        list: List<JSONObject>,
    ) = JSONObject()
        .put("current", current)
        .put("mustChoose", mustChoose)
        .put("list", JSONArray(list))

    @Test
    fun veraSavedDetectsPinLockedAndKidsProfilesAndGatesOfflineDownloads() {
        val adultUnlocked = profilesJson("a1", mustChoose = false, list = listOf(profile("a1")))
        assertFalse(VeraSaved.isPinLockedProfile(adultUnlocked))
        assertFalse(VeraSaved.isKidsProfile(adultUnlocked))

        val mustChooseSnap = profilesJson("a1", mustChoose = true, list = listOf(profile("a1")))
        assertTrue(VeraSaved.isPinLockedProfile(mustChooseSnap))

        val veraPinSnap = profilesJson("a1", list = listOf(profile("a1", pinToOpen = true)))
        assertTrue(VeraSaved.isPinLockedProfile(veraPinSnap))

        val stremioPinSnap = profilesJson("a1", list = listOf(profile("a1", stremioPin = true)))
        assertTrue(VeraSaved.isPinLockedProfile(stremioPinSnap))

        val mixedUnlockedActive = profilesJson(
            "a1",
            list = listOf(profile("a1"), profile("a2", stremioPin = true), profile("k1", kids = 7)),
        )
        assertFalse(VeraSaved.isPinLockedProfile(mixedUnlockedActive))
        assertTrue(VeraSaved.isPinLockedProfile(mixedUnlockedActive, viewerId = "a2"))
        assertTrue(VeraSaved.isKidsProfile(mixedUnlockedActive, viewerId = "k1"))

        val unknownActiveWithPinSibling = profilesJson(
            "missing",
            list = listOf(profile("a1"), profile("a2", pinToOpen = true)),
        )
        assertTrue("Unknown active profile must fail closed when any profile has a PIN", VeraSaved.isPinLockedProfile(unknownActiveWithPinSibling))

        assertFalse(VeraSaved.offlineDownloadsBlocked(lastKids = false, lastPinLocked = false))
        assertTrue(VeraSaved.offlineDownloadsBlocked(lastKids = true, lastPinLocked = false))
        assertTrue(VeraSaved.offlineDownloadsBlocked(lastKids = false, lastPinLocked = true))
        assertTrue(VeraSaved.offlineDownloadsBlocked(lastKids = true, lastPinLocked = true))
    }

    // ---- Item 4: VeraWho & VeraProfileEditor lock policies ----

    @Test
    fun profilePickerEditAddAndStremioPinPoliciesEnforceLockAndKidsGuards() {
        assertFalse(veraCanEditProfiles(mustChoose = true))
        assertTrue(veraCanEditProfiles(mustChoose = false))

        assertFalse(veraCanShowAddProfile(mustChoose = true, isKids = false, canAdd = true, canManage = true, pinVerified = true))
        assertFalse(veraCanShowAddProfile(mustChoose = false, isKids = true, canAdd = true, canManage = true, pinVerified = false))
        assertTrue(veraCanShowAddProfile(mustChoose = false, isKids = true, canAdd = true, canManage = true, pinVerified = true))
        assertFalse(veraCanShowAddProfile(mustChoose = false, isKids = false, canAdd = false, canManage = true, pinVerified = false))
        assertFalse(veraCanShowAddProfile(mustChoose = false, isKids = false, canAdd = true, canManage = false, pinVerified = false))
        assertTrue(veraCanShowAddProfile(mustChoose = false, isKids = false, canAdd = true, canManage = true, pinVerified = false))

        assertFalse(veraCanEditStremioPin(limited = false, mustChoose = true))
        assertFalse(veraCanEditStremioPin(limited = true, mustChoose = false))
        assertFalse(veraCanEditStremioPin(limited = true, mustChoose = true))
        assertTrue(veraCanEditStremioPin(limited = false, mustChoose = false))
    }

    // ---- Item 7: Subtitle download 5 MB cap + cleanup ----

    private fun fakeResponse(code: Int, body: ResponseBody, contentLengthHeader: String? = null): Response {
        val builder = Response.Builder()
            .request(Request.Builder().url("https://subs.example/track.srt").build())
            .protocol(Protocol.HTTP_1_1)
            .code(code)
            .message("OK")
            .body(body)
        if (contentLengthHeader != null) builder.header("Content-Length", contentLengthHeader)
        return builder.build()
    }

    private fun unknownLengthBody(bytes: ByteArray): ResponseBody = object : ResponseBody() {
        override fun contentType() = "text/plain".toMediaType()
        override fun contentLength(): Long = -1L
        override fun source(): BufferedSource = Buffer().write(bytes)
    }

    @Test
    fun subtitleDownloadCapIsFiveMegabytesAndRejectsOversizedDeclaredOrStreamedResponses() {
        assertEquals(5L * 1024 * 1024, MAX_DOWNLOAD_SUBTITLE_BYTES)

        val dir = Files.createTempDirectory("vera-sub-cap-test").toFile()
        try {
            // 1) Normal subtitle under limit succeeds
            val okFile = File(dir, "ok.srt")
            val content = "1\n00:00:01,000 --> 00:00:03,000\nHello\n"
            val okResp = fakeResponse(200, content.toResponseBody("text/plain".toMediaType()))
            assertTrue(saveSubtitleBounded(okResp, okFile, maxBytes = 1024L))
            assertTrue(okFile.exists())
            assertEquals(content, okFile.readText())

            // 2) Declared Content-Length over limit fails and leaves no file
            val bigHeaderFile = File(dir, "big-header.srt")
            val bigDeclaredBody = object : ResponseBody() {
                override fun contentType() = "text/plain".toMediaType()
                override fun contentLength(): Long = MAX_DOWNLOAD_SUBTITLE_BYTES + 1L
                override fun source(): BufferedSource = Buffer().writeUtf8("ignored")
            }
            assertFalse(saveSubtitleBounded(fakeResponse(200, bigDeclaredBody), bigHeaderFile))
            assertFalse("Oversized declared subtitle must not leave a file", bigHeaderFile.exists())

            // 3) Chunked/unknown Content-Length stream exceeding cap aborts and deletes partial file
            val streamedFile = File(dir, "streamed-too-big.srt")
            val oversizedBytes = ByteArray(20_000) { 'A'.code.toByte() }
            val streamedResp = fakeResponse(200, unknownLengthBody(oversizedBytes))
            assertFalse(saveSubtitleBounded(streamedResp, streamedFile, maxBytes = 4096L))
            assertFalse("Partial oversized subtitle file must be deleted", streamedFile.exists())

            // 4) Non-2xx response fails cleanly
            val errFile = File(dir, "err.srt")
            assertFalse(saveSubtitleBounded(fakeResponse(404, "not found".toResponseBody("text/plain".toMediaType())), errFile))
            assertFalse(errFile.exists())
        } finally {
            dir.deleteRecursively()
        }
    }

    /** A download during a cast went through the player route: the page then opened the phone's player and stopped the TV */
    @Test
    fun aDownloadLeavesWhatPlaysAlone() {
        val beside = com.notdxbi.dxbi.tv.phone.Stremio.Companion::downloadsBeside
        assertTrue(beside(PlayTarget.Download, false, false, true))
        assertTrue(beside(PlayTarget.Download, false, true, false))
        assertTrue(beside(PlayTarget.Download, true, false, false))
        assertFalse(beside(PlayTarget.Download, false, false, false))
        assertFalse(beside(PlayTarget.Cast, false, false, true))
    }

    // ---- Pass 2A #5: Kids profile external player & download bypass blocks ----

    @Test
    fun kidsProfileBlocksExternalPlayerAndDownloadRouting() {
        assertEquals(
            PlayTarget.Player,
            com.notdxbi.dxbi.tv.phone.Stremio.resolvePlaybackDestination(
                target = PlayTarget.External,
                isKids = true,
                torrent = false,
                castConnected = false,
                playInOtherApp = true,
            ),
        )
        assertEquals(
            PlayTarget.Player,
            com.notdxbi.dxbi.tv.phone.Stremio.resolvePlaybackDestination(
                target = PlayTarget.Player,
                isKids = true,
                torrent = false,
                castConnected = false,
                playInOtherApp = true,
            ),
        )
        assertEquals(
            null,
            com.notdxbi.dxbi.tv.phone.Stremio.resolvePlaybackDestination(
                target = PlayTarget.Download,
                isKids = true,
                torrent = false,
                castConnected = false,
                playInOtherApp = false,
            ),
        )
        assertEquals(
            PlayTarget.External,
            com.notdxbi.dxbi.tv.phone.Stremio.resolvePlaybackDestination(
                target = PlayTarget.Player,
                isKids = false,
                torrent = false,
                castConnected = false,
                playInOtherApp = true,
            ),
        )
        assertEquals(
            PlayTarget.Download,
            com.notdxbi.dxbi.tv.phone.Stremio.resolvePlaybackDestination(
                target = PlayTarget.Download,
                isKids = false,
                torrent = false,
                castConnected = false,
                playInOtherApp = false,
            ),
        )

        // (picked for the TV, which dropped since: never on the phone instead)
        assertEquals(
            PlayTarget.Cast,
            com.notdxbi.dxbi.tv.phone.Stremio.resolvePlaybackDestination(
                target = PlayTarget.Cast,
                isKids = false,
                torrent = false,
                castConnected = false,
                playInOtherApp = true,
            ),
        )

        assertEquals(Phone.PlayDecision.BuiltIn, Phone.resolvePlayDecision("External", isKids = true))
        assertEquals(Phone.PlayDecision.BlockedDownload, Phone.resolvePlayDecision("Download", isKids = true))
        assertEquals(Phone.PlayDecision.External, Phone.resolvePlayDecision("External", isKids = false))
        assertEquals(Phone.PlayDecision.Download, Phone.resolvePlayDecision("Download", isKids = false))
        assertEquals(Phone.PlayDecision.Cast, Phone.resolvePlayDecision("Cast", isKids = true))
    }

    // ---- Pass 2D #9: PIN lockout wait-time formatting ----

    @Test
    fun pinLockoutMessageFormatsRetryAfterSeconds() {
        assertEquals(
            "Too many tries. Wait 2s.",
            com.notdxbi.dxbi.tv.phone.ui.settings.veraPinLockoutMessage(
                JSONObject().put("locked", true).put("retryAfterMs", 1500L),
            ),
        )
        assertEquals(
            "Too many tries. Wait 30s.",
            com.notdxbi.dxbi.tv.phone.ui.settings.veraPinLockoutMessage(
                JSONObject().put("locked", true).put("retryAfterMs", 30_000L),
            ),
        )
        assertEquals(
            "Too many tries. Wait 30s.",
            com.notdxbi.dxbi.tv.phone.ui.settings.veraPinLockoutMessage(
                JSONObject().put("locked", true),
            ),
        )
        assertEquals(
            null,
            com.notdxbi.dxbi.tv.phone.ui.settings.veraPinLockoutMessage(
                JSONObject().put("wrongPin", true),
            ),
        )
        assertEquals(null, com.notdxbi.dxbi.tv.phone.ui.settings.veraPinLockoutMessage(null))
    }

    // ---- Pass 2A #9 & #10: phone-cache scrubbing ----

    @Test
    fun scrubForDiskRemovesSensitiveFieldsWithoutMutatingLiveJson() {
        val ctx = JSONObject()
            .put("signedIn", true)
            .put("veraShareAccount", "acct-1")
            .put("addons", JSONArray().put(JSONObject().put("transportUrl", "https://secret/token/manifest.json")))
        val diskCtx = com.notdxbi.dxbi.tv.phone.Stremio.scrubForDisk("ctx", ctx)
        assertFalse(diskCtx.has("addons"))
        assertTrue(diskCtx.optBoolean("signedIn"))
        assertTrue("Live ctx must stay untouched", ctx.has("addons"))

        val board = JSONObject().put(
            "catalogs",
            JSONArray().put(JSONObject().put("name", "Popular").put("discover", "#/discover/https%3A%2F%2Fsecret")),
        )
        val diskBoard = com.notdxbi.dxbi.tv.phone.Stremio.scrubForDisk("board", board)
        assertFalse(diskBoard.getJSONArray("catalogs").getJSONObject(0).has("discover"))
        assertTrue(board.getJSONArray("catalogs").getJSONObject(0).has("discover"))

        // A title its addon marks adult is never kept: 18+ may be off by the next start
        val mixed = JSONObject().put("catalogs", JSONArray().put(JSONObject().put("items", JSONArray()
            .put(JSONObject().put("id", "tt1").put("adult", true))
            .put(JSONObject().put("id", "tt2").put("genres", JSONArray().put("Drama")))
            .put(JSONObject().put("id", "tt3").put("genres", JSONArray().put("Adult"))))))
        val kept = com.notdxbi.dxbi.tv.phone.Stremio.scrubForDisk("board", mixed).getJSONArray("catalogs").getJSONObject(0).getJSONArray("items")
        assertEquals(listOf("tt2"), (0 until kept.length()).map { kept.getJSONObject(it).getString("id") })
        assertEquals(3, mixed.getJSONArray("catalogs").getJSONObject(0).getJSONArray("items").length())

        // Home's rows come back after a restart, but not those an older version saved without their addons' adult marks
        assertEquals(1, com.notdxbi.dxbi.tv.phone.Stremio.savedBoard(diskBoard.toString())!!.getJSONArray("catalogs").length())
        assertEquals(null, com.notdxbi.dxbi.tv.phone.Stremio.savedBoard(board.toString()))
        assertEquals(null, com.notdxbi.dxbi.tv.phone.Stremio.savedBoard("{"))
        assertEquals(null, com.notdxbi.dxbi.tv.phone.Stremio.savedBoard(null))

        val cw = JSONObject().put(
            "items",
            JSONArray().put(JSONObject().put("id", "tt1").put("play", "#/player/secret-stream-link")),
        )
        val diskCw = com.notdxbi.dxbi.tv.phone.Stremio.scrubForDisk("continue_watching_preview", cw)
        assertFalse(diskCw.getJSONArray("items").getJSONObject(0).has("play"))
        assertTrue(cw.getJSONArray("items").getJSONObject(0).has("play"))
    }

    // ---- Pass 2A #2: Downloads stream client disables SSL downgrades ----

    @Test
    fun downloadsStreamClientBlocksDowngradesAllowsUpgradesAndScopesHeaders() {
        val client = buildDownloadStreamClient(
            streamUrl = "https://origin.example/video.mkv",
            rawHeaders = mapOf("Cookie" to "s=1", "Referer" to "https://origin.example/", "Range" to "bytes=0-"),
            baseClient = okhttp3.OkHttpClient.Builder().followSslRedirects(true).build(),
        )
        assertTrue(client.followSslRedirects)
        assertTrue(client.networkInterceptors.any { it is NoHttpsDowngradeInterceptor })
        assertTrue(client.networkInterceptors.any { it is com.notdxbi.dxbi.tv.playback.VeraStreamHeaderInterceptor })
        // Range header stripped so addons cannot override seeking/resuming
        val sanitized = com.notdxbi.dxbi.tv.playback.VeraStreamHeaderInterceptor.sanitizeHeaders(
            mapOf("Range" to "bytes=0-", "Referer" to "https://origin.example/")
        )
        assertFalse(sanitized.containsKey("Range"))
        assertEquals("https://origin.example/", sanitized["Referer"])
    }

    // ---- Pass 2A #11 & #15 + Round 2 M3: URL validation & offline PIN lock ----

    @Test
    fun externalUrlValidatorsAndOfflinePinGateFailClosed() {
        assertTrue(com.notdxbi.dxbi.tv.phone.Addon.isSafeHttpUrl("https://addon.example/configure"))
        assertTrue(com.notdxbi.dxbi.tv.phone.Addon.isSafeHttpUrl("http://addon.example/configure"))
        assertFalse(com.notdxbi.dxbi.tv.phone.Addon.isSafeHttpUrl("javascript:alert(1)"))
        assertFalse(com.notdxbi.dxbi.tv.phone.Addon.isSafeHttpUrl("intent://foo#Intent;end"))
        assertFalse(com.notdxbi.dxbi.tv.phone.Addon.isSafeHttpUrl("file:///etc/passwd"))
        assertFalse(com.notdxbi.dxbi.tv.phone.Addon.isSafeHttpUrl("tel:+15551234567"))

        assertTrue(com.notdxbi.dxbi.tv.phone.ui.isWikipediaCriticsUrl("https://en.wikipedia.org/wiki/Inception"))
        assertFalse(com.notdxbi.dxbi.tv.phone.ui.isWikipediaCriticsUrl("http://en.wikipedia.org/wiki/Inception"))
        assertFalse(com.notdxbi.dxbi.tv.phone.ui.isWikipediaCriticsUrl("https://en.wikipedia.org.evil.com/wiki/Inception"))
        assertFalse(com.notdxbi.dxbi.tv.phone.ui.isWikipediaCriticsUrl("https://user@en.wikipedia.org/wiki/Inception"))
        assertFalse(com.notdxbi.dxbi.tv.phone.ui.isWikipediaCriticsUrl("javascript:alert(1)"))

        assertTrue(ExternalPlayer.isAllowedMediaUrl("https://cdn.example/movie.mkv"))
        assertTrue(ExternalPlayer.isAllowedMediaUrl("http://192.168.1.5:11470/stream"))
        assertTrue(ExternalPlayer.isAllowedMediaUrl("file:///storage/emulated/0/movie.mkv"))
        assertTrue(ExternalPlayer.isAllowedMediaUrl("content://com.example.provider/video/1"))
        assertFalse(ExternalPlayer.isAllowedMediaUrl("intent://scan/#Intent;end"))
        assertFalse(ExternalPlayer.isAllowedMediaUrl("tel:+15551234567"))
        assertFalse(ExternalPlayer.isAllowedMediaUrl("javascript:alert(1)"))
        assertFalse(ExternalPlayer.isAllowedMediaUrl("data:video/mp4;base64,AA=="))

        // VeraSaved cold-start offline PIN lock stays closed; same-session unlocked adult may play offline; kids stays blocked
        assertTrue(VeraSaved.isOfflinePinBlocked(lastPinLocked = true, online = false, engineReady = true, sessionUnlocked = false))
        assertTrue(VeraSaved.isOfflinePinBlocked(lastPinLocked = true, online = false, engineReady = false, sessionUnlocked = false))
        assertTrue(VeraSaved.isOfflinePinBlocked(lastPinLocked = true, online = true, engineReady = false, sessionUnlocked = false))
        assertFalse(VeraSaved.isOfflinePinBlocked(lastPinLocked = true, online = false, engineReady = true, sessionUnlocked = true))
        assertFalse(VeraSaved.isOfflinePinBlocked(lastPinLocked = true, online = true, engineReady = true, sessionUnlocked = false))
        assertFalse(VeraSaved.isOfflinePinBlocked(lastPinLocked = false, online = false, engineReady = false, sessionUnlocked = false))
        assertTrue(VeraSaved.offlineDownloadsBlocked(lastKids = true, lastPinLocked = false, sessionUnlocked = true))
    }
}
