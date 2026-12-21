package com.notdxbi.dxbi.tv

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.File
import java.nio.file.Files

class VeraUpdatesFallbackTest {

    private var prevToken: String? = null

    @Before
    fun setUp() {
        prevToken = Updates.veraToken
    }

    @After
    fun tearDown() {
        Updates.veraToken = prevToken
    }

    private fun mockClient(handler: (Request) -> Response): OkHttpClient =
        OkHttpClient.Builder()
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

    @Test
    fun getRetriesOnceUnauthenticatedOn401And403() {
        for (authFailure in listOf(401, 403)) {
            Updates.veraToken = "revoked-token"
            val authHeaders = mutableListOf<String?>()
            val client = mockClient { req ->
                authHeaders.add(req.header("Authorization"))
                if (req.header("Authorization") != null) {
                    response(req, authFailure, """{"message":"Bad credentials"}""".toByteArray())
                } else {
                    response(req, 200, """{"tag_name":"v2.38.700"}""".toByteArray())
                }
            }

            val body = Updates.get("https://api.github.com/repos/Oldales/vera/releases/latest", client)
            assertEquals("""{"tag_name":"v2.38.700"}""", body)
            assertEquals(listOf("Bearer revoked-token", null), authHeaders)
        }
    }

    @Test
    fun getDoesNotLoopWhenUnauthenticatedRetryAlsoFailsOrNoToken() {
        Updates.veraToken = "revoked-token"
        var calls = 0
        val failingClient = mockClient { req ->
            calls++
            response(req, 403, """{"message":"rate limit"}""".toByteArray())
        }
        assertNull(Updates.get("https://api.github.com/repos/Oldales/vera/releases/latest", failingClient))
        assertEquals(2, calls)

        Updates.veraToken = null
        calls = 0
        assertNull(Updates.get("https://api.github.com/repos/Oldales/vera/releases/latest", failingClient))
        assertEquals(1, calls)
    }

    @Test
    fun fetchApkRetriesOnceUnauthenticatedOn401And403() {
        for (authFailure in listOf(401, 403)) {
            Updates.veraToken = "revoked-token"
            val authHeaders = mutableListOf<String?>()
            val payload = "fake-apk-bytes-$authFailure".toByteArray()
            val client = mockClient { req ->
                authHeaders.add(req.header("Authorization"))
                if (req.header("Authorization") != null) {
                    response(req, authFailure, "Unauthorized".toByteArray(), "text/plain")
                } else {
                    response(req, 200, payload, "application/octet-stream")
                }
            }

            val dir = Files.createTempDirectory("vera-updates-test").toFile()
            try {
                val apk = File(dir, "vera.apk")
                val err = Updates.fetchApkWith(
                    url = "https://api.github.com/repos/Oldales/vera/releases/assets/42",
                    apk = apk,
                    size = payload.size.toLong(),
                    version = "2.38.700",
                    client = client,
                ) { true }
                assertNull("Expected successful download after $authFailure fallback, got: $err", err)
                assertTrue(apk.exists())
                assertArrayEquals(payload, apk.readBytes())
                assertEquals(listOf("Bearer revoked-token", null), authHeaders)
            } finally {
                dir.deleteRecursively()
            }
        }
    }

    @Test
    fun fetchApkWithoutAuthHeaderDoesNotRetryOn403() {
        Updates.veraToken = "revoked-token"
        var calls = 0
        val client = mockClient { req ->
            calls++
            response(req, 403, "Forbidden".toByteArray(), "text/plain")
        }
        val dir = Files.createTempDirectory("vera-updates-noauth").toFile()
        try {
            val apk = File(dir, "vera.apk")
            // Non-API URL does not receive Authorization header, so 403 should not trigger a duplicate request
            val err = Updates.fetchApkWith(
                url = "https://github.com/Oldales/vera/releases/download/v2.38.700/Vera-Android.apk",
                apk = apk,
                size = -1,
                version = "2.38.700",
                client = client,
            ) { true }
            assertEquals("the server answered 403", err)
            assertEquals(1, calls)
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun fromPageWorksEvenWhileVeraPrivateIsTrueAndFallsBackAfterApiFailure() {
        Updates.veraToken = "revoked-token"
        val requested = mutableListOf<String>()
        val repo = BuildConfig.UPDATE_REPO
        val asset = BuildConfig.APK_NAME
        val client = mockClient { req ->
            val url = req.url.toString()
            requested.add("${req.method} $url")
            when {
                url.startsWith("https://api.github.com/") ->
                    response(req, 403, """{"message":"rate limit"}""".toByteArray())
                url == "https://github.com/$repo/releases/latest" -> {
                    val redirected = req.newBuilder()
                        .url("https://github.com/$repo/releases/tag/v2.38.700")
                        .build()
                    response(redirected, 200)
                }
                url == "https://github.com/$repo/releases/download/v2.38.700/$asset" ->
                    response(req, 200)
                else -> response(req, 404)
            }
        }

        // API fails even after unauthenticated retry; fromPage() succeeds without VERA_PRIVATE blocking it
        assertNull(Updates.fromApi(client))
        val fallback = Updates.fromPage(client)
        assertNotNull("Expected fromPage() fallback to succeed", fallback)
        assertEquals("2.38.700", fallback!!.version)
        assertEquals("https://github.com/$repo/releases/download/v2.38.700/$asset", fallback.url)
        assertEquals(-1L, fallback.size)
        assertTrue(requested.any { it == "HEAD https://github.com/$repo/releases/latest" })
        assertTrue(requested.any { it == "HEAD https://github.com/$repo/releases/download/v2.38.700/$asset" })
    }

    @Test
    fun fromPageReturnsNullWhenPrivateRepoReturns404OrLoginRedirect() {
        val repo = BuildConfig.UPDATE_REPO
        val client = mockClient { req ->
            val redirected = req.newBuilder()
                .url("https://github.com/login?return_to=%2F$repo%2Freleases%2Flatest")
                .build()
            response(redirected, 200)
        }
        assertNull(Updates.fromPage(client))
    }
}
