package com.notdxbi.dxbi.tv

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File
import java.nio.file.Files
import java.security.MessageDigest

class VeraClientSecurityTest {

    private fun mockClient(handler: (Request) -> Response): OkHttpClient =
        OkHttpClient.Builder()
            .followSslRedirects(false)
            .addInterceptor { chain -> handler(chain.request()) }
            .build()

    private fun response(
        request: Request,
        code: Int,
        body: ByteArray = ByteArray(0),
        contentType: String = "application/json",
    ): Response = Response.Builder()
        .request(request)
        .protocol(Protocol.HTTP_1_1)
        .code(code)
        .message(if (code in 200..299) "OK" else "HTTP $code")
        .body(body.toResponseBody(contentType.toMediaType()))
        .build()

    private fun sha256(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    // --- Client M-1: External URI scheme allowlist ---

    @Test
    fun openExternalAllowsOnlyHttpHttpsAndMailtoByDefault() {
        assertTrue(MainActivity.isAllowedExternalUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ"))
        assertTrue(MainActivity.isAllowedExternalUrl("http://example.com/path?a=1"))
        assertTrue(MainActivity.isAllowedExternalUrl("HTTPS://EXAMPLE.COM/path"))
        assertTrue(MainActivity.isAllowedExternalUrl("mailto:support@example.com"))
        assertTrue(MainActivity.isAllowedExternalUrl("  https://example.com/trimmed  "))

        // market:// is rejected by default (only allowed for the explicit Play Store button)
        assertFalse(MainActivity.isAllowedExternalUrl("market://details?id=com.google.android.webview"))
        assertTrue(MainActivity.isAllowedExternalUrl("market://details?id=com.google.android.webview", allowMarket = true))
        assertFalse(MainActivity.isAllowedExternalUrl("market:evil", allowMarket = true))

        // Dangerous schemes rejected
        val blocked = listOf(
            "file:///etc/passwd",
            "content://com.notdxbi.dxbi.tv.updates/foo.apk",
            "tel:+15551234567",
            "sms:+15551234567",
            "intent://scan/#Intent;scheme=zxing;package=com.google.zxing.client.android;end",
            "javascript:alert(1)",
            "data:text/html,<script>alert(1)</script>",
            "vbscript:msgbox(1)",
            "stremio://evil.example/manifest.json",
            "http:///no-host",
            "https://",
            "mailto:",
            "",
            "   ",
        )
        for (url in blocked) {
            assertFalse("Expected $url to be rejected", MainActivity.isAllowedExternalUrl(url))
            assertFalse("Expected $url to be rejected even with allowMarket", MainActivity.isAllowedExternalUrl(url, allowMarket = true))
        }
    }

    // --- Client M-2 / L-2: Strict HTTPS Stremio origin matching ---

    @Test
    fun stremioOriginRequiresHttpsExactHostAndDefaultPort() {
        val host = MainActivity.RELEASE_HOST
        assertTrue(MainActivity.isStremioPageUrl("https://$host/", host))
        assertTrue(MainActivity.isStremioPageUrl("https://$host:443/#/dxbi", host))
        assertTrue(MainActivity.isStremioPageUrl("HTTPS://$host/path", host))

        // Reject HTTP downgrade, prefix-spoofed domains, subdomains, and non-443 ports
        assertFalse(MainActivity.isStremioPageUrl("http://$host/", host))
        assertFalse(MainActivity.isStremioPageUrl("https://$host.evil.com/", host))
        assertFalse(MainActivity.isStremioPageUrl("https://evil.$host/", host))
        assertFalse(MainActivity.isStremioPageUrl("https://$host:8443/", host))
        assertFalse(MainActivity.isStremioPageUrl("file:///$host", host))
        assertFalse(MainActivity.isStremioPageUrl(null, host))
    }

    // --- Client M-3: Updater host allowlist, version sanitization, SHA-256 & cert checks ---

    @Test
    fun updaterUrlAllowlistPermitsOnlyThisReposReleases() {
        // The hops GitHub takes for a release file (checked 2026-12-21): releases/latest/download ->
        // releases/download/<tag> -> release-assets.githubusercontent.com/github-production-release-asset/...
        val allowed = listOf(
            "https://api.github.com/repos/Oldales/vera/releases/latest",
            "https://api.github.com/repos/Oldales/vera/releases?per_page=30",
            "https://api.github.com/repos/Oldales/vera/releases/assets/100",
            "https://api.github.com/repos/oldales/Vera/releases/latest",
            "https://github.com/Oldales/vera/releases/latest",
            "https://github.com/Oldales/vera/releases/tag/v2.38.618",
            "https://github.com/Oldales/vera/releases/latest/download/dxbi.plugin.js",
            "https://github.com/Oldales/vera/releases/download/v2.38.616/Vera-Android.apk",
            "https://release-assets.githubusercontent.com/github-production-release-asset/123/file?sp=r&sig=x",
        )
        for (url in allowed) {
            assertTrue("Expected $url to be allowed", Updates.isAllowedUpdateUrl(url))
        }

        val blocked = listOf(
            // another repo, or not a release, on the right hosts
            "https://github.com/someone/vera/releases/download/v1/Vera-Android.apk",
            "https://github.com/Oldales/vera-fork/releases/latest",
            "https://github.com/Oldales/vera/raw/main/Vera-Android.apk",
            "https://github.com/Oldales/vera/archive/main.zip",
            "https://github.com/Oldales/vera",
            "https://github.com/Oldales/vera/releases",
            "https://github.com/Oldales/vera/releases/../raw/main/Vera-Android.apk",
            "https://api.github.com/repos/someone/vera/releases/latest",
            "https://api.github.com/repos/Oldales/vera/contents/x",
            "https://api.github.com/user",
            "https://objects.githubusercontent.com/github-production-release-asset-123/file.apk",
            "https://codeload.githubusercontent.com/some/path",
            "https://raw.githubusercontent.com/Oldales/vera/main/x.apk",
            "https://release-assets.githubusercontent.com/other/file.apk",
            "https://github.com:8443/Oldales/vera/releases/latest",
            "http://github.com/Oldales/vera/releases/latest",
            "http://api.github.com/repos/Oldales/vera/releases/latest",
            "http://objects.githubusercontent.com/file.apk",
            "https://evil.example/Vera-Android.apk",
            "https://evilgithub.com/Vera-Android.apk",
            "https://evilgithubusercontent.com/Vera-Android.apk",
            "https://github.com.evil.example/Vera-Android.apk",
            "https://github.com@evil.example/Vera-Android.apk",
            "file:///tmp/Vera-Android.apk",
            "",
        )
        for (url in blocked) {
            assertFalse("Expected $url to be blocked", Updates.isAllowedUpdateUrl(url))
        }
    }

    /** `retryAgain` in vera/proofs/UpdateSheetSpec.lean: only a problem that can pass gets another try, three at most */
    @Test
    fun downloadRetriesOnlyProblemsThatCanPass() {
        val passing = listOf(
            "the download was interrupted (timeout)",
            "the download was incomplete (10 of 20 bytes)",
            "the server sent an empty update",
            "the update couldn't be saved",
            "the server answered 408",
            "the server answered 429",
            "the server answered 503",
        )
        for (problem in passing) {
            assertTrue(problem, Updates.retryAgain(problem, 1))
            assertTrue(problem, Updates.retryAgain(problem, 2))
            assertFalse(problem, Updates.retryAgain(problem, 3))
        }
        val permanent = listOf(
            "the update address isn't trusted",
            "the update redirect address isn't trusted",
            "the download was interrupted (Blocked untrusted update host: evil.example)",
            "the downloaded update failed checksum verification",
            "the downloaded file isn't a Vera 2.38.619 app",
            "the server answered 403",
            "the server answered 404",
        )
        for (problem in permanent) assertFalse(problem, Updates.retryAgain(problem, 1))
    }

    @Test
    fun sanitizeVersionRejectsPathTraversalAndIllegalChars() {
        assertEquals("2.38.616", Updates.sanitizeVersion("2.38.616"))
        assertEquals("2.38.616.342", Updates.sanitizeVersion("2.38.616.342"))
        assertEquals("2.38.616-rc_1", Updates.sanitizeVersion("2.38.616-rc_1"))

        val invalid = listOf(
            "",
            "   ",
            ".",
            "..",
            "../evil",
            "../../etc/passwd",
            "2.38/../../evil",
            "2.38\\..\\evil",
            "2.38..616",
            ".hidden",
            "-leading-dash",
            "2.38 616",
            "2.38;rm -rf /",
            "2.38\u0000evil",
        )
        for (v in invalid) {
            assertNull("Expected version '$v' to be rejected", Updates.sanitizeVersion(v))
        }
    }

    @Test
    fun parseSha256ForAssetHandlesStandardSha256sumFormats() {
        val hashA = "a".repeat(64)
        val hashB = "B".repeat(64)
        val sums = """
            $hashA  Vera-Android-arm64-v8a.apk
            $hashB *./Vera-Android.apk
            not-a-valid-hash  Vera-TV.apk
        """.trimIndent()

        assertEquals(hashA, Updates.parseSha256ForAsset(sums, "Vera-Android-arm64-v8a.apk"))
        assertEquals(hashB.lowercase(), Updates.parseSha256ForAsset(sums, "Vera-Android.apk"))
        assertNull(Updates.parseSha256ForAsset(sums, "Vera-TV.apk"))
        assertNull(Updates.parseSha256ForAsset(sums, "Missing.apk"))
    }

    @Test
    fun fetchApkRejectsUntrustedUrlUntrustedRedirectAndBadChecksum() {
        val payload = "signed-apk-payload".toByteArray()
        val goodHash = sha256(payload)
        val badHash = "0".repeat(64)

        val dir = Files.createTempDirectory("vera-sec-test").toFile()
        try {
            val apk = File(dir, "dxbi-tv-2.38.700.apk")

            // 1. Untrusted initial URL is rejected without network call
            var calls = 0
            val countingClient = mockClient { req ->
                calls++
                response(req, 200, payload, "application/octet-stream")
            }
            val errUntrusted = Updates.fetchApkWith(
                url = "https://evil.example/Vera-Android.apk",
                apk = apk,
                size = payload.size.toLong(),
                version = "2.38.700",
                client = countingClient,
                expectedSha256 = goodHash,
            ) { true }
            assertEquals("the update address isn't trusted", errUntrusted)
            assertEquals(0, calls)

            // 2. Untrusted redirect target is rejected
            val badRedirectClient = mockClient { req ->
                val redirected = req.newBuilder().url("http://objects.githubusercontent.com/downgraded.apk").build()
                response(redirected, 200, payload, "application/octet-stream")
            }
            val errRedirect = Updates.fetchApkWith(
                url = "https://github.com/Oldales/vera/releases/download/v2.38.700/Vera-Android.apk",
                apk = apk,
                size = payload.size.toLong(),
                version = "2.38.700",
                client = badRedirectClient,
                expectedSha256 = goodHash,
            ) { true }
            assertEquals("the update redirect address isn't trusted", errRedirect)
            assertFalse(Updates.retryAgain(errRedirect!!, 1))
            assertFalse(apk.exists())

            // 3. SHA-256 mismatch is rejected and partial file deleted
            val okClient = mockClient { req -> response(req, 200, payload, "application/octet-stream") }
            val errHash = Updates.fetchApkWith(
                url = "https://github.com/Oldales/vera/releases/download/v2.38.700/Vera-Android.apk",
                apk = apk,
                size = payload.size.toLong(),
                version = "2.38.700",
                client = okClient,
                expectedSha256 = badHash,
            ) { true }
            assertEquals("the downloaded update failed checksum verification", errHash)
            assertFalse(Updates.retryAgain(errHash!!, 1))
            assertFalse(apk.exists())

            // 4. Matching SHA-256 succeeds
            val errOk = Updates.fetchApkWith(
                url = "https://github.com/Oldales/vera/releases/download/v2.38.700/Vera-Android.apk",
                apk = apk,
                size = payload.size.toLong(),
                version = "2.38.700",
                client = okClient,
                expectedSha256 = goodHash,
            ) { true }
            assertNull(errOk)
            assertTrue(apk.exists())
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun fromApiExtractsSha256SumsAndResolveExpectedSha256VerifiesIt() {
        val apkName = BuildConfig.APK_NAME
        val expectedHash = "c".repeat(64)
        val sumsUrl = "https://api.github.com/repos/Oldales/vera/releases/assets/999"
        val apkUrl = "https://api.github.com/repos/Oldales/vera/releases/assets/100"
        val releaseJson = """
            {
              "tag_name": "v2.38.900",
              "assets": [
                {"name": "$apkName", "state": "uploaded", "url": "$apkUrl", "size": 1234},
                {"name": "SHA256SUMS.txt", "state": "uploaded", "url": "$sumsUrl", "size": 128}
              ]
            }
        """.trimIndent()
        var sumsAcceptHeader: String? = null
        val client = mockClient { req ->
            when (req.url.toString()) {
                "https://api.github.com/repos/${BuildConfig.UPDATE_REPO}/releases/latest" ->
                    response(req, 200, releaseJson.toByteArray())
                sumsUrl -> {
                    sumsAcceptHeader = req.header("Accept")
                    response(req, 200, "$expectedHash  $apkName\n".toByteArray(), "application/octet-stream")
                }
                else -> response(req, 404)
            }
        }

        val latest = Updates.fromApi(client)
        assertNotNull(latest)
        assertEquals("2.38.900", latest!!.version)
        assertEquals(apkName, latest.assetName)
        assertEquals(sumsUrl, latest.sha256SumsUrl)

        val resolved = Updates.resolveExpectedSha256(latest, requireSha256 = true, client = client)
        assertEquals(expectedHash, resolved)
        assertEquals("application/octet-stream", sumsAcceptHeader)

        // Missing SHA256SUMS.txt fails closed when required
        val missingSums = Updates.Latest("2.38.900", apkUrl, 1234, apkName, null)
        try {
            Updates.resolveExpectedSha256(missingSums, requireSha256 = true, client = client)
            fail("Expected missing SHA256SUMS.txt to throw when required")
        } catch (e: IllegalStateException) {
            assertTrue(e.message!!.contains("SHA256SUMS.txt"))
        }
        // Optional (e.g. beta without SHA256SUMS.txt) returns null
        assertNull(Updates.resolveExpectedSha256(missingSums, requireSha256 = false, client = client))
    }

    @Test
    fun signingCertificateVerificationEnforcesMatchAndReleasePin() {
        val pinned = Updates.VERA_PINNED_CERT_SHA256
        val betaPinned = Updates.VERA_BETA_PINNED_CERT_SHA256
        val other = "1".repeat(64)

        assertTrue(pinned != betaPinned)

        // Release build on Oldales/vera: must match both installed cert and pinned production Vera cert
        assertTrue(Updates.isTrustedSigningCerts(setOf(pinned), setOf(pinned), isDebugBuild = false, updateRepo = "Oldales/vera", isBetaBuild = false))
        assertFalse(Updates.isTrustedSigningCerts(setOf(betaPinned), setOf(betaPinned), isDebugBuild = false, updateRepo = "Oldales/vera", isBetaBuild = false))
        assertFalse(Updates.isTrustedSigningCerts(setOf(other), setOf(pinned), isDebugBuild = false, updateRepo = "Oldales/vera", isBetaBuild = false))
        assertFalse(Updates.isTrustedSigningCerts(setOf(other), setOf(other), isDebugBuild = false, updateRepo = "Oldales/vera", isBetaBuild = false))
        assertFalse(Updates.isTrustedSigningCerts(emptySet(), setOf(pinned), isDebugBuild = false, updateRepo = "Oldales/vera", isBetaBuild = false))
        assertFalse(Updates.isTrustedSigningCerts(setOf(pinned), emptySet(), isDebugBuild = false, updateRepo = "Oldales/vera", isBetaBuild = false))

        // Beta build on Oldales/vera: must match both installed cert and pinned isolated Vera Beta cert
        assertTrue(Updates.isTrustedSigningCerts(setOf(betaPinned), setOf(betaPinned), isDebugBuild = false, updateRepo = "Oldales/vera", isBetaBuild = true))
        assertFalse(Updates.isTrustedSigningCerts(setOf(pinned), setOf(pinned), isDebugBuild = false, updateRepo = "Oldales/vera", isBetaBuild = true))
        assertFalse(Updates.isTrustedSigningCerts(setOf(other), setOf(betaPinned), isDebugBuild = false, updateRepo = "Oldales/vera", isBetaBuild = true))
        assertFalse(Updates.isTrustedSigningCerts(setOf(other), setOf(other), isDebugBuild = false, updateRepo = "Oldales/vera", isBetaBuild = true))

        // Debug build: allows matching debug cert, rejects mismatched cert
        assertTrue(Updates.isTrustedSigningCerts(setOf(other), setOf(other), isDebugBuild = true, updateRepo = "Oldales/vera", isBetaBuild = false))
        assertFalse(Updates.isTrustedSigningCerts(setOf(pinned), setOf(other), isDebugBuild = true, updateRepo = "Oldales/vera", isBetaBuild = false))

        // Fork release build: allows matching fork cert, rejects mismatched cert
        assertTrue(Updates.isTrustedSigningCerts(setOf(other), setOf(other), isDebugBuild = false, updateRepo = "someone/fork", isBetaBuild = false))
        assertFalse(Updates.isTrustedSigningCerts(setOf(pinned), setOf(other), isDebugBuild = false, updateRepo = "someone/fork", isBetaBuild = false))
    }

    // --- Pass 2A #1: WebView origin drift detection ---

    @Test
    fun webViewOriginDriftSkipsInitialBlankAndTriggersOnOffOrigin() {
        val host = MainActivity.RELEASE_HOST
        assertFalse(MainActivity.shouldReloadDriftedOrigin(null, host))
        assertFalse(MainActivity.shouldReloadDriftedOrigin("", host))
        assertFalse(MainActivity.shouldReloadDriftedOrigin("about:blank", host))
        assertFalse(MainActivity.shouldReloadDriftedOrigin("https://$host/#/dxbi", host))

        assertTrue(MainActivity.shouldReloadDriftedOrigin("https://evil.example/form", host))
        assertTrue(MainActivity.shouldReloadDriftedOrigin("http://$host/", host))
        assertTrue(MainActivity.shouldReloadDriftedOrigin("https://$host.evil.example/", host))
    }

    // --- Pass 2A #6: TorrentEngine hardening ---

    @Test
    fun torrentEngineValidatesHashPathContainmentTokenHostRangeAndMetadataCap() {
        val validHash = "0123456789abcdef0123456789abcdef01234567"
        assertTrue(TorrentEngine.isValidInfoHash(validHash))
        assertTrue(TorrentEngine.isValidInfoHash(validHash.uppercase()))
        assertFalse(TorrentEngine.isValidInfoHash("short"))
        assertFalse(TorrentEngine.isValidInfoHash("../" + "a".repeat(37)))
        assertFalse(TorrentEngine.isValidInfoHash("g".repeat(40)))
        assertFalse(TorrentEngine.isValidInfoHash(null))

        val root = Files.createTempDirectory("vera-torrent-root").toFile()
        try {
            val nested = TorrentEngine.safeTorrentFile(root, "Season1/ep01.mkv")
            assertTrue(TorrentEngine.isPathWithinRoot(nested, root))
            assertFalse(TorrentEngine.isPathWithinRoot(root, root))
            // (a folder beside it whose name starts the same isn't inside it)
            assertFalse(TorrentEngine.isPathWithinRoot(java.io.File(root.path + "-other", "ep01.mkv"), root))
            try {
                TorrentEngine.safeTorrentFile(root, "../../etc/passwd")
                fail("Expected traversal path to throw")
            } catch (_: java.io.IOException) {
            }
        } finally {
            root.deleteRecursively()
        }

        val tok = "deadbeef0123456789abcdef01234567"
        assertTrue(TorrentEngine.isAllowedHostHeader("127.0.0.1:45678", 45678))
        assertTrue(TorrentEngine.isAllowedHostHeader("localhost:45678", 45678))
        assertFalse(TorrentEngine.isAllowedHostHeader("evil.example:45678", 45678))
        assertFalse(TorrentEngine.isAllowedHostHeader("127.0.0.1:9999", 45678))
        assertFalse(TorrentEngine.isAllowedHostHeader(null, 45678))

        assertEquals(
            TorrentEngine.RouteResult.Play(validHash, 2),
            TorrentEngine.parseAuthorizedRoute("/t/$tok/$validHash/2", "127.0.0.1:8080", 8080, tok),
        )
        assertEquals(
            TorrentEngine.RouteResult.Kept(validHash, 0),
            TorrentEngine.parseAuthorizedRoute("/k/$tok/$validHash/0", "localhost:8080", 8080, tok),
        )
        assertEquals(
            TorrentEngine.RouteResult.Forbidden,
            TorrentEngine.parseAuthorizedRoute("/t/wrongtoken/$validHash/0", "127.0.0.1:8080", 8080, tok),
        )
        assertEquals(
            TorrentEngine.RouteResult.Forbidden,
            TorrentEngine.parseAuthorizedRoute("/t/$tok/$validHash/0", "rebind.evil:8080", 8080, tok),
        )
        assertEquals(
            TorrentEngine.RouteResult.NotFound,
            TorrentEngine.parseAuthorizedRoute("/t/$tok/not-a-hash/0", "127.0.0.1:8080", 8080, tok),
        )

        assertTrue(TorrentEngine.isMetadataSizeAllowed(ByteArray(128)))
        assertFalse(TorrentEngine.isMetadataSizeAllowed(ByteArray(0)))
        assertFalse(TorrentEngine.isMetadataSizeAllowed(null))
        assertFalse(TorrentEngine.isMetadataSizeAllowed(ByteArray(TorrentEngine.MAX_METADATA_BYTES + 1)))

        assertEquals(TorrentEngine.ByteRangeResult.Unsatisfiable, TorrentEngine.parseByteRange(null, 0L))
        assertEquals(TorrentEngine.ByteRangeResult.Unsatisfiable, TorrentEngine.parseByteRange("bytes=0-10", 0L))
        assertEquals(TorrentEngine.ByteRangeResult.Unsatisfiable, TorrentEngine.parseByteRange("bytes=500-100", 1000L))
        assertEquals(TorrentEngine.ByteRangeResult.Unsatisfiable, TorrentEngine.parseByteRange("bytes=1000-", 1000L))
        assertEquals(TorrentEngine.ByteRangeResult.Unsatisfiable, TorrentEngine.parseByteRange("bytes=-0", 1000L))
        assertEquals(TorrentEngine.ByteRangeResult.Valid(0L, 999L, ranged = false), TorrentEngine.parseByteRange(null, 1000L))
        assertEquals(TorrentEngine.ByteRangeResult.Valid(100L, 499L, ranged = true), TorrentEngine.parseByteRange("bytes=100-499", 1000L))
        assertEquals(TorrentEngine.ByteRangeResult.Valid(900L, 999L, ranged = true), TorrentEngine.parseByteRange("bytes=-100", 1000L))
    }

    // --- Pass 2A #7: ServerFinder hardening ---

    @Test
    fun serverFinderEnforcesJsonValuesObjectSizeCapAndNoRedirects() {
        assertTrue(ServerFinder.isValidSettingsResponse("""{"values":{"serverVersion":"4.20.8"}}""".byteInputStream()))
        assertFalse(ServerFinder.isValidSettingsResponse("""{"note":"contains \"values\" substring"}""".byteInputStream()))
        assertFalse(ServerFinder.isValidSettingsResponse("""{"values":"not-an-object"}""".byteInputStream()))
        assertFalse(ServerFinder.isValidSettingsResponse("""{"values":[1,2,3]}""".byteInputStream()))
        assertFalse(ServerFinder.isValidSettingsResponse("not json".byteInputStream()))
        val oversized = """{"values":{"pad":"${"A".repeat(ServerFinder.MAX_SETTINGS_BYTES)}"}}"""
        assertFalse(ServerFinder.isValidSettingsResponse(oversized.byteInputStream()))

        // Verify live HTTP redirect is rejected (instanceFollowRedirects = false)
        java.net.ServerSocket(0, 4, java.net.InetAddress.getByName("127.0.0.1")).use { ss ->
            val port = ss.localPort
            val t = Thread {
                repeat(2) {
                    val s = try { ss.accept() } catch (_: Throwable) { return@Thread }
                    try {
                        s.soTimeout = 1000
                        val req = s.getInputStream().bufferedReader().readLine()
                        if (req != null) {
                            s.getOutputStream().write(
                                ("HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:$port/ok\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").toByteArray(),
                            )
                            s.getOutputStream().flush()
                        }
                    } catch (_: Throwable) {
                    } finally {
                        runCatching { s.close() }
                    }
                }
            }.apply { isDaemon = true; start() }
            assertFalse("Redirecting /settings must be rejected", ServerFinder.isServer("127.0.0.1", port))
            t.join(1500)
        }
    }

    // --- Pass 2A #8: Updates cache wipe guard ---

    @Test
    fun updatesRefusesCacheWipeWhileInstallSessionOrExternalViewActive() {
        assertTrue(Updates.canWipeUpdateCache(Updates.InstallState.Idle))
        assertFalse(Updates.canWipeUpdateCache(Updates.InstallState.ExternalView))
        assertFalse(Updates.canWipeUpdateCache(Updates.InstallState.SessionActive(sessionId = 42)))
    }

    // --- Pass 2A #2 & #15: VeraHttp secret query params & SSRF publicGet ---

    @Test
    fun veraHttpSecretQueryAndPrivateIpSsrfProtection() {
        val secretUrls = listOf(
            "https://api.example/x?api_key=1",
            "https://api.example/x?apikey=1",
            "https://api.example/x?token=1",
            "https://api.example/x?key=1",
            "https://api.example/x?auth=1",
            "https://api.example/x?access_token=1",
            "https://api.example/x?secret=1",
            "https://api.example/x?password=1",
            "https://api.example/x?sig=1",
            "https://api.example/x?SIGNATURE=1",
        )
        for (u in secretUrls) {
            assertTrue("Expected secret query detected for $u", com.notdxbi.dxbi.tv.diagnostics.VeraHttp.hasSecretQueryParam(okhttp3.HttpUrl.run { u.toHttpUrl() }))
        }
        assertFalse(com.notdxbi.dxbi.tv.diagnostics.VeraHttp.hasSecretQueryParam(okhttp3.HttpUrl.run { "https://api.example/x?page=2&lang=en".toHttpUrl() }))

        val blockedHosts = listOf(
            "127.0.0.1",
            "localhost",
            "10.0.0.1",
            "172.16.0.1",
            "172.31.255.254",
            "192.168.1.1",
            "100.64.0.1",
            "100.127.255.254",
            "169.254.169.254",
            "0.0.0.0",
            "[::1]",
            "[fc00::1]",
            "[fd12:3456::1]",
            "[fe80::1]",
            "[::ffff:10.0.0.1]",
            "[::ffff:192.168.1.1]",
        )
        for (h in blockedHosts) {
            assertTrue("Expected private/local host blocked: $h", com.notdxbi.dxbi.tv.diagnostics.VeraHttp.isPrivateOrLocalHost(h))
        }
        for (pub in listOf("1.1.1.1", "8.8.8.8", "172.32.0.1", "100.128.0.1", "subtitles.example.com")) {
            assertFalse("Expected public host allowed: $pub", com.notdxbi.dxbi.tv.diagnostics.VeraHttp.isPrivateOrLocalHost(pub))
        }

        // publicGet blocks literal private IP, non-http scheme, DNS-resolved private IP, HTTPS->HTTP downgrade, and >5 redirects
        assertFalse(com.notdxbi.dxbi.tv.diagnostics.VeraHttp.publicGet("http://10.0.0.1/sub.srt") { _, _ -> true })
        assertFalse(com.notdxbi.dxbi.tv.diagnostics.VeraHttp.publicGet("http://169.254.169.254/latest/meta-data") { _, _ -> true })
        assertFalse(com.notdxbi.dxbi.tv.diagnostics.VeraHttp.publicGet("file:///etc/passwd") { _, _ -> true })
        val privateDns = object : okhttp3.Dns {
            override fun lookup(hostname: String): List<java.net.InetAddress> = listOf(java.net.InetAddress.getByName("10.0.0.5"))
        }
        try {
            com.notdxbi.dxbi.tv.diagnostics.VeraHttp.publicOnlyDns(privateDns).lookup("rebind.example.com")
            fail("Expected private DNS resolution to be rejected")
        } catch (_: java.net.UnknownHostException) {
        }

        val downgradeClient = mockClient { req ->
            Response.Builder()
                .request(req)
                .protocol(Protocol.HTTP_1_1)
                .code(302)
                .message("Found")
                .header("Location", "http://subtitles.example.com/downgraded.srt")
                .body(ByteArray(0).toResponseBody("text/plain".toMediaType()))
                .build()
        }
        assertFalse(
            com.notdxbi.dxbi.tv.diagnostics.VeraHttp.publicGet(
                "https://subtitles.example.com/sub.srt",
                clientOverride = downgradeClient,
            ) { _, _ -> true },
        )

        var hops = 0
        val loopClient = mockClient { req ->
            hops++
            Response.Builder()
                .request(req)
                .protocol(Protocol.HTTP_1_1)
                .code(302)
                .message("Found")
                .header("Location", "https://subtitles.example.com/hop$hops.srt")
                .body(ByteArray(0).toResponseBody("text/plain".toMediaType()))
                .build()
        }
        assertFalse(
            com.notdxbi.dxbi.tv.diagnostics.VeraHttp.publicGet(
                "https://subtitles.example.com/hop0.srt",
                maxRedirects = 5,
                clientOverride = loopClient,
            ) { _, _ -> true },
        )
        assertEquals(6, hops) // initial + 5 redirects -> aborted on 6th redirect response
    }

    // --- Pass 2A #10: VeraPluginSecrets AES-256-GCM encryption ---

    @Test
    fun pluginSecretsEncryptsAndDetectsTampering() {
        val keyGen = javax.crypto.KeyGenerator.getInstance("AES").apply { init(256) }
        val key = keyGen.generateKey()
        val payload = """{"tmdbKey":"tmdb-secret","veraOpenRouterKey":"sk-or-v1-abc"}"""
        val enc1 = com.notdxbi.dxbi.tv.diagnostics.VeraPluginSecrets.encryptString(payload, key)
        val enc2 = com.notdxbi.dxbi.tv.diagnostics.VeraPluginSecrets.encryptString(payload, key)
        assertTrue(enc1.startsWith("v1:"))
        assertFalse("Ciphertext must not contain plaintext key", enc1.contains("tmdb-secret"))
        assertFalse("Each encryption must use a fresh random IV", enc1 == enc2)
        assertEquals(payload, com.notdxbi.dxbi.tv.diagnostics.VeraPluginSecrets.decryptString(enc1, key))
        assertEquals(payload, com.notdxbi.dxbi.tv.diagnostics.VeraPluginSecrets.decryptString(enc2, key))
        // Tampered blob fails GCM auth
        val tampered = enc1.dropLast(2) + if (enc1.endsWith("AA")) "BB" else "AA"
        assertNull(com.notdxbi.dxbi.tv.diagnostics.VeraPluginSecrets.decryptString(tampered, key))
        assertNull(com.notdxbi.dxbi.tv.diagnostics.VeraPluginSecrets.decryptString("plaintext", key))
    }
}
