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
}
