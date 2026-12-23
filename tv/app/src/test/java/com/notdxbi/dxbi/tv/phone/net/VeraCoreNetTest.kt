package com.notdxbi.dxbi.tv.phone.net

import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.util.Locale
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.roundToInt
import kotlin.math.sin

class VeraCoreNetTest {

    @Rule
    @JvmField
    val tmp = TemporaryFolder()

    private data class RecordedHttp(
        val method: String,
        val path: String,
        val headers: Map<String, String>,
        val body: String,
    )

    private class LocalHttpServer(
        private val handler: (method: String, path: String, headers: Map<String, String>, body: String, count: Int) -> Triple<Int, Map<String, String>, ByteArray>,
    ) : AutoCloseable {
        private val socket = ServerSocket(0, 32, InetAddress.getByName("127.0.0.1"))
        val port: Int get() = socket.localPort
        val recorded = CopyOnWriteArrayList<RecordedHttp>()
        private val counter = AtomicInteger(0)
        private val thread = Thread({
            while (!socket.isClosed) {
                val client = try { socket.accept() } catch (_: Throwable) { break }
                try {
                    client.soTimeout = 3000
                    val inp = BufferedInputStream(client.getInputStream())
                    fun readLine(): String? {
                        val out = ByteArrayOutputStream()
                        var prev = -1
                        while (true) {
                            val b = inp.read()
                            if (b == -1) return if (out.size() == 0) null else out.toString("UTF-8")
                            if (b == '\n'.code) {
                                val s = out.toString("UTF-8")
                                return if (prev == '\r'.code) s.dropLast(1) else s
                            }
                            out.write(b)
                            prev = b
                        }
                    }
                    val reqLine = readLine() ?: continue
                    val parts = reqLine.split(" ")
                    val method = parts.getOrNull(0) ?: "GET"
                    val path = parts.getOrNull(1) ?: "/"
                    val headers = LinkedHashMap<String, String>()
                    while (true) {
                        val line = readLine() ?: break
                        if (line.isEmpty()) break
                        val idx = line.indexOf(':')
                        if (idx > 0) {
                            headers[line.substring(0, idx).trim().lowercase(Locale.US)] = line.substring(idx + 1).trim()
                        }
                    }
                    val contentLength = headers["content-length"]?.toIntOrNull()?.coerceAtLeast(0) ?: 0
                    val reqBytes = ByteArray(contentLength)
                    var readTotal = 0
                    while (readTotal < contentLength) {
                        val n = inp.read(reqBytes, readTotal, contentLength - readTotal)
                        if (n <= 0) break
                        readTotal += n
                    }
                    val reqBody = String(reqBytes, 0, readTotal, Charsets.UTF_8)
                    recorded.add(RecordedHttp(method, path, headers, reqBody))
                    val (code, respHeaders, respBytes) = handler(method, path, headers, reqBody, counter.incrementAndGet())
                    val head = buildString {
                        append("HTTP/1.1 ").append(code).append(" OK\r\n")
                        for ((k, v) in respHeaders) {
                            append(k).append(": ").append(v).append("\r\n")
                        }
                        if (!respHeaders.keys.any { it.equals("Content-Length", ignoreCase = true) }) {
                            append("Content-Length: ").append(respBytes.size).append("\r\n")
                        }
                        append("Connection: close\r\n\r\n")
                    }
                    val out = client.getOutputStream()
                    out.write(head.toByteArray(Charsets.UTF_8))
                    if (!method.equals("HEAD", ignoreCase = true) && respBytes.isNotEmpty()) {
                        out.write(respBytes)
                    }
                    out.flush()
                } catch (_: Throwable) {
                } finally {
                    runCatching { client.close() }
                }
            }
        }, "vera-core-net-test").apply { isDaemon = true }

        init { thread.start() }

        override fun close() {
            runCatching { socket.close() }
            thread.join(1000)
        }
    }

    // --- VeraHttp tests ---

    @Test
    fun getCachedHitsDiskCacheAndForceNetworkBypassesCache() {
        val cacheDir = tmp.newFolder("api_cache_hit")
        VeraHttp.initApiCacheDir(cacheDir)
        LocalHttpServer { _, _, _, _, count ->
            Triple(
                200,
                mapOf("Content-Type" to "application/json", "Cache-Control" to "no-cache"),
                """{"call":$count}""".toByteArray(Charsets.UTF_8),
            )
        }.use { server ->
            val recorded = server.recorded
            val url = "http://127.0.0.1:${server.port}/tmdb/movie/1"
            val policy = VeraHttp.VeraCachePolicy(maxAgeSeconds = 60, staleOnErrorSeconds = 0)

            val first = VeraHttp.getCached(url, policy = policy)
            assertNotNull(first)
            assertEquals(200, first!!.code)
            assertFalse(first.fromCache)
            assertEquals("""{"call":1}""", first.body)
            assertEquals(1, recorded.size)

            val second = VeraHttp.getCached(url, policy = policy)
            assertNotNull(second)
            assertEquals(200, second!!.code)
            assertTrue(second.fromCache)
            assertEquals("""{"call":1}""", second.body)
            assertEquals(1, recorded.size)

            val forced = VeraHttp.getCached(url, policy = policy, forceNetwork = true)
            assertNotNull(forced)
            assertEquals(200, forced!!.code)
            assertFalse(forced.fromCache)
            assertEquals("""{"call":2}""", forced.body)
            assertEquals(2, recorded.size)
        }
    }

    @Test
    fun getCachedServesStaleOn500AndWhenServerShutsDown() {
        val cacheDir = tmp.newFolder("api_cache_stale")
        VeraHttp.initApiCacheDir(cacheDir)
        val mode = AtomicReference("ok")
        val srv = LocalHttpServer { _, _, _, _, _ ->
            when (mode.get()) {
                "ok" -> Triple(
                    200,
                    mapOf("Content-Type" to "application/json"),
                    """{"cached":"ok"}""".toByteArray(Charsets.UTF_8),
                )
                else -> Triple(
                    500,
                    mapOf("Content-Type" to "text/plain"),
                    "boom".toByteArray(Charsets.UTF_8),
                )
            }
        }
        val recorded = srv.recorded
        val url = "http://127.0.0.1:${srv.port}/stale-test"
        val policy = VeraHttp.VeraCachePolicy(maxAgeSeconds = 1, staleOnErrorSeconds = 300)
        srv.use {
            val warm = VeraHttp.getCached(url, policy = policy)
            assertNotNull(warm)
            assertEquals(200, warm!!.code)
            assertFalse(warm.fromCache)
            assertEquals(1, recorded.size)

            // Let maxAgeSeconds=1 expire so OkHttp hits the network on the next call
            Thread.sleep(1_200L)
            mode.set("err500")
            val on500 = VeraHttp.getCached(url, policy = policy)
            assertNotNull(on500)
            assertEquals(200, on500!!.code)
            assertTrue(on500.fromCache)
            assertEquals("""{"cached":"ok"}""", on500.body)
            assertEquals(2, recorded.size)
        }

        // Server is now shut down -> IOException triggers stale fallback
        val offline = VeraHttp.getCached(url, policy = policy)
        assertNotNull(offline)
        assertEquals(200, offline!!.code)
        assertTrue(offline.fromCache)
        assertEquals("""{"cached":"ok"}""", offline.body)
    }

    @Test
    fun getCachedMaxBytesRejectsOversizedResponseWithoutLeakingUrlOrSecrets() {
        val cacheDir = tmp.newFolder("api_cache_maxbytes")
        VeraHttp.initApiCacheDir(cacheDir)
        LocalHttpServer { _, _, _, _, _ ->
            Triple(
                200,
                mapOf("Content-Type" to "text/plain"),
                "X".repeat(512).toByteArray(Charsets.UTF_8),
            )
        }.use { server ->
            val url = "http://127.0.0.1:${server.port}/secret-endpoint?api_key=super_secret_token"
            val ex = assertThrows(IOException::class.java) {
                VeraHttp.getCached(url, maxBytes = 64L)
            }
            assertEquals("Response exceeded byte limit", ex.message)
            assertFalse(ex.message!!.contains("super_secret_token"))
            assertFalse(ex.message!!.contains("secret-endpoint"))
        }
    }

    @Test
    fun getCachedNeverDiskCachesAuthorizationOrApiKeySecrets() {
        val cacheDir = tmp.newFolder("api_cache_no_secret")
        VeraHttp.initApiCacheDir(cacheDir)
        LocalHttpServer { _, _, _, _, count ->
            Triple(
                200,
                mapOf("Content-Type" to "application/json", "Cache-Control" to "public, max-age=3600"),
                """{"call":$count}""".toByteArray(Charsets.UTF_8),
            )
        }.use { server ->
            val policy = VeraHttp.VeraCachePolicy(maxAgeSeconds = 1800, staleOnErrorSeconds = 0)
            val bearerUrl = "http://127.0.0.1:${server.port}/3/find/tt0133093"
            val b1 = VeraHttp.getCached(bearerUrl, policy = policy, headers = mapOf("Authorization" to "Bearer secret.jwt.1"))
            val b2 = VeraHttp.getCached(bearerUrl, policy = policy, headers = mapOf("Authorization" to "Bearer secret.jwt.1"))
            assertFalse(b1!!.fromCache)
            assertFalse(b2!!.fromCache)
            assertEquals("""{"call":2}""", b2.body)

            val queryUrl = "http://127.0.0.1:${server.port}/3/find/tt0133093?api_key=v3_secret_99"
            val q1 = VeraHttp.getCached(queryUrl, policy = policy)
            val q2 = VeraHttp.getCached(queryUrl, policy = policy)
            assertFalse(q1!!.fromCache)
            assertFalse(q2!!.fromCache)
            assertEquals("""{"call":4}""", q2.body)
        }
    }

    @Test
    fun userAgentNamesVeraAndItsVersion() {
        assertTrue(VeraNet.USER_AGENT.matches(Regex("Vera/[0-9][^ ]* \\(Android; https://github.com/Oldales/vera\\)")))
        val headers = VeraNet.userAgentHeaders(mapOf("Accept" to "application/json", "User-Agent" to "okhttp/4"))
        assertEquals(VeraNet.USER_AGENT, headers["User-Agent"])
        assertEquals("application/json", headers["Accept"])
    }

    @Test
    fun isPrivateAddonUrlFlagsConfigPathsAndQueriesOnly() {
        fun private(u: String) = VeraHttp.isPrivateAddonUrl(u.toHttpUrl())
        assertFalse(private("https://v3-cinemeta.strem.io/catalog/movie/top.json"))
        assertFalse(private("https://v3-cinemeta.strem.io/catalog/movie/top/skip=20.json"))
        assertFalse(private("https://v3-cinemeta.strem.io/meta/series/tt0944947.json"))
        assertFalse(private("https://v3-cinemeta.strem.io/manifest.json"))
        assertFalse(private("https://api.themoviedb.org/3/movie/550/release_dates?api_key=x"))
        assertFalse(private("https://en.wikipedia.org/w/api.php?action=parse"))
        assertTrue(private("https://addon.example/eyJrZXkiOiJzZWNyZXQifQ/catalog/movie/top.json"))
        assertTrue(private("https://addon.example/eyJrZXkiOiJzZWNyZXQifQ/catalog/movie/top/skip=20.json"))
        assertTrue(private("https://addon.example/eyJrZXkiOiJzZWNyZXQifQ/meta/movie/tt1.json"))
        assertTrue(private("https://addon.example/eyJrZXkiOiJzZWNyZXQifQ/manifest.json"))
        assertTrue(private("https://addon.example/catalog/movie/top.json?token=SECRET"))
    }

    @Test
    fun getCachedNeverDiskCachesAddonUrlsWithConfigAndPurgesOldEntries() {
        val cacheDir = tmp.newFolder("api_cache_addon_cfg")
        val mode = AtomicReference("ok")
        val srv = LocalHttpServer { _, _, _, _, count ->
            if (mode.get() == "ok") {
                Triple(
                    200,
                    mapOf("Content-Type" to "application/json", "Cache-Control" to "public, max-age=3600"),
                    """{"metas":[],"call":$count}""".toByteArray(Charsets.UTF_8),
                )
            } else {
                Triple(500, mapOf("Content-Type" to "text/plain"), "boom".toByteArray(Charsets.UTF_8))
            }
        }
        val base = "http://127.0.0.1:${srv.port}"
        val plainUrl = "$base/catalog/movie/top.json"
        val configUrl = "$base/cfgSECRET123/catalog/movie/top.json"
        fun cacheMentions(text: String) = cacheDir.walkTopDown().filter { it.isFile }.any { f ->
            f.readBytes().toString(Charsets.ISO_8859_1).contains(text)
        }
        srv.use {
            // An older build stored the config URL in plain text
            val oldCache = okhttp3.Cache(cacheDir, 1024L * 1024)
            val oldClient = okhttp3.OkHttpClient.Builder().cache(oldCache).build()
            oldClient.newCall(okhttp3.Request.Builder().url(configUrl).build()).execute().use { it.body?.string() }
            oldCache.close()
            assertTrue(cacheMentions("cfgSECRET123"))

            VeraHttp.initApiCacheDir(cacheDir)
            val policy = VeraHttp.VeraCachePolicy(maxAgeSeconds = 600, staleOnErrorSeconds = 86400)

            val p1 = VeraHttp.getCached(plainUrl, policy = policy)
            assertFalse(cacheMentions("cfgSECRET123"))
            val p2 = VeraHttp.getCached(plainUrl, policy = policy)
            assertFalse(p1!!.fromCache)
            assertTrue(p2!!.fromCache)

            val c1 = VeraHttp.getCached(configUrl, policy = policy)
            val c2 = VeraHttp.getCached(configUrl, policy = policy)
            assertFalse(c1!!.fromCache)
            assertFalse(c2!!.fromCache)
            assertEquals(200, c2.code)
            assertFalse(cacheMentions("cfgSECRET123"))

            // When the server fails, a plain catalog still has its cached copy; a config URL has none
            mode.set("err")
            val stalePlain = VeraHttp.getCached(plainUrl, policy = policy, timeoutMs = 2_000)
            assertEquals(200, stalePlain!!.code)
            assertTrue(stalePlain.fromCache)
            val errConfig = VeraHttp.getCached(configUrl, policy = policy, timeoutMs = 2_000)
            assertEquals(500, errConfig!!.code)
        }
    }

    @Test
    fun getCachedManualRedirectKeepsSameOriginHeadersStripsCrossOriginAndRejectsFileScheme() {
        val cacheDir = tmp.newFolder("api_cache_redir")
        VeraHttp.initApiCacheDir(cacheDir)
        LocalHttpServer { _, path, _, _, _ ->
            if (path == "/same-1") {
                Triple(302, mapOf("Location" to "/same-2"), ByteArray(0))
            } else {
                Triple(200, mapOf("Content-Type" to "text/plain"), "ok:$path".toByteArray(Charsets.UTF_8))
            }
        }.use { srvB ->
            val recB = srvB.recorded
            LocalHttpServer { _, path, _, _, _ ->
                when (path) {
                    "/cross" -> Triple(
                        302,
                        mapOf("Location" to "http://127.0.0.1:${srvB.port}/cross-target"),
                        ByteArray(0),
                    )
                    "/to-file" -> Triple(
                        302,
                        mapOf("Location" to "file:///etc/passwd"),
                        ByteArray(0),
                    )
                    else -> Triple(404, emptyMap(), ByteArray(0))
                }
            }.use { srvA ->
                val recA = srvA.recorded
                val headers = mapOf("Authorization" to "Bearer secret123", "X-Custom" to "abc")

                // Same-origin redirect keeps custom headers
                val sameResp = VeraHttp.getCached(
                    "http://127.0.0.1:${srvB.port}/same-1",
                    headers = headers,
                )
                assertNotNull(sameResp)
                assertEquals(200, sameResp!!.code)
                assertEquals("ok:/same-2", sameResp.body)
                assertEquals("http://127.0.0.1:${srvB.port}/same-2", sameResp.finalUrl)
                assertEquals("Bearer secret123", recB[0].headers["authorization"])
                assertEquals("Bearer secret123", recB[1].headers["authorization"])
                assertEquals("abc", recB[1].headers["x-custom"])

                // Cross-origin redirect strips custom headers
                recB.clear()
                val crossResp = VeraHttp.getCached(
                    "http://127.0.0.1:${srvA.port}/cross",
                    headers = headers,
                )
                assertNotNull(crossResp)
                assertEquals(200, crossResp!!.code)
                assertEquals("ok:/cross-target", crossResp.body)
                assertEquals("Bearer secret123", recA.single().headers["authorization"])
                assertNull(recB.single().headers["authorization"])
                assertNull(recB.single().headers["x-custom"])

                // file:// scheme rejected directly and across redirect
                assertNull(VeraHttp.getCached("file:///etc/passwd"))
                assertNull(VeraHttp.getCached("http://127.0.0.1:${srvA.port}/to-file"))
            }
        }
    }

    @Test
    fun postJsonAndHeadOrRangeCheckBehaveProperly() {
        val cacheDir = tmp.newFolder("api_cache_misc")
        VeraHttp.initApiCacheDir(cacheDir)
        val server = LocalHttpServer { method, path, headers, _, _ ->
            when {
                method == "POST" && path == "/ai" -> Triple(
                    200,
                    mapOf("Content-Type" to "application/json"),
                    """{"ok":true}""".toByteArray(Charsets.UTF_8),
                )
                path == "/range-ok" && headers["range"] == "bytes=0-0" -> Triple(
                    206,
                    mapOf("Content-Range" to "bytes 0-0/100"),
                    ByteArray(1),
                )
                path == "/full-200" -> Triple(200, emptyMap(), "hello".toByteArray(Charsets.UTF_8))
                path == "/redir-ok" -> Triple(302, mapOf("Location" to "/range-ok"), ByteArray(0))
                path == "/redir-file" -> Triple(302, mapOf("Location" to "file:///tmp/x"), ByteArray(0))
                path == "/missing" -> Triple(404, emptyMap(), ByteArray(0))
                else -> Triple(500, emptyMap(), ByteArray(0))
            }
        }
        val recorded = server.recorded
        val port = server.port
        server.use {
            val postResp = VeraHttp.postJson(
                "http://127.0.0.1:$port/ai",
                """{"prompt":"hi"}""",
                headers = mapOf("Authorization" to "Bearer sk-test"),
            )
            assertNotNull(postResp)
            assertEquals(200, postResp!!.code)
            assertEquals("""{"ok":true}""", postResp.body)
            assertTrue(recorded[0].headers["content-type"]!!.startsWith("application/json"))
            assertEquals("Bearer sk-test", recorded[0].headers["authorization"])
            assertEquals("""{"prompt":"hi"}""", recorded[0].body)
            assertNull(VeraHttp.postJson("file:///etc/passwd", "{}"))

            assertTrue(VeraHttp.headOrRangeCheck("http://127.0.0.1:$port/range-ok"))
            assertTrue(VeraHttp.headOrRangeCheck("http://127.0.0.1:$port/full-200"))
            assertTrue(VeraHttp.headOrRangeCheck("http://127.0.0.1:$port/redir-ok"))
            assertFalse(VeraHttp.headOrRangeCheck("http://127.0.0.1:$port/redir-file"))
            assertFalse(VeraHttp.headOrRangeCheck("http://127.0.0.1:$port/missing"))
            assertFalse(VeraHttp.headOrRangeCheck("file:///etc/passwd"))
            assertEquals(true, VeraHttp.headOrRangeProbe("http://127.0.0.1:$port/range-ok"))
            assertEquals(false, VeraHttp.headOrRangeProbe("http://127.0.0.1:$port/missing"))
        }
        assertFalse(VeraHttp.headOrRangeCheck("http://127.0.0.1:$port/range-ok"))
        // (the server is gone: no answer, not "missing")
        assertNull(VeraHttp.headOrRangeProbe("http://127.0.0.1:$port/range-ok"))
    }

    // --- VeraPluginSettings tests ---

    @Test
    fun pluginSettingsDefaultsAndOverridesAndMalformedJson() {
        val defaults = PluginSettings()
        assertEquals("", defaults.tmdbKey)
        assertEquals("", defaults.tvdbKey)
        assertEquals("", defaults.mdblistKey)
        assertTrue(defaults.reviews)
        assertTrue(defaults.skipButtons)
        assertEquals("off", defaults.autoSkip)
        assertEquals("", defaults.veraOpenRouterKey)
        assertTrue(defaults.veraAiRerank)
        assertTrue(defaults.veraAiPosterCheck)
        assertTrue(defaults.veraVectorMoreLike)

        assertEquals(defaults, VeraPluginSettings.fromJson(null))
        assertEquals(defaults, VeraPluginSettings.fromJson(""))
        assertEquals(defaults, VeraPluginSettings.fromJson("{}"))
        assertEquals(defaults, VeraPluginSettings.fromJson("not-json"))
        assertEquals(defaults, VeraPluginSettings.fromJson("[1,2,3]"))

        val wrongTypes = VeraPluginSettings.fromJson(
            """{"tmdbKey":null,"tvdbKey":123,"reviews":"nope","skipButtons":null,"autoSkip":false,"veraOpenRouterKey":["a"],"veraAiRerank":"no","veraAiPosterCheck":0,"veraVectorMoreLike":1}""",
        )
        assertEquals(defaults, wrongTypes)

        val custom = VeraPluginSettings.fromJson(
            """{"tmdbKey":"  t_key  ","tvdbKey":" v_key ","mdblistKey":" m_key ","reviews":false,"skipButtons":false,"autoSkip":" all ","veraOpenRouterKey":" sk-123 ","veraAiRerank":false,"veraAiPosterCheck":false,"veraVectorMoreLike":false}""",
        )
        assertEquals("t_key", custom.tmdbKey)
        assertEquals("v_key", custom.tvdbKey)
        assertEquals("m_key", custom.mdblistKey)
        assertFalse(custom.reviews)
        assertFalse(custom.skipButtons)
        assertEquals("all", custom.autoSkip)
        assertEquals("sk-123", custom.veraOpenRouterKey)
        assertFalse(custom.veraAiRerank)
        assertFalse(custom.veraAiPosterCheck)
        assertFalse(custom.veraVectorMoreLike)

        // (Home's billboard rotation: a string from Settings or a number; what can't be read is the default)
        fun seconds(value: String) = VeraPluginSettings.fromJson("{\"billboardInterval\":$value}").billboardSeconds
        assertEquals(9, defaults.billboardSeconds)
        assertEquals(14, seconds("\"14\""))
        assertEquals(6, seconds("6"))
        assertEquals(0, seconds("\"0\""))
        for (bad in listOf("\"x\"", "\"-3\"", "null", "true")) assertEquals(9, seconds(bad))
    }

    @Test
    fun pluginSettingsUseBorrowedKeysOnlyInTheAbsenceOfOwnKeys() {
        val borrowed = JSONObject()
            .put("account", "member")
            .put("tmdbKey", JSONObject().put("v", " shared-tmdb ").put("from", "Alex"))
            .put("tvdbKey", JSONObject().put("v", " shared-tvdb ").put("from", "Sam"))
            .put("mdblistKey", JSONObject().put("v", " ").put("from", "Jo"))
        val raw = JSONObject().put("tmdbKey", " own-tmdb ").put("tvdbKey", " ")
            .put("veraBorrowedKey", borrowed.toString())
        val settings = VeraPluginSettings.fromJson(raw.toString(), "member")
        assertEquals("own-tmdb", settings.tmdbKey)
        assertEquals("shared-tvdb", settings.tvdbKey)
        assertEquals("", settings.mdblistKey)
        assertEquals(mapOf("tvdbKey" to "Sam"), settings.sharedBy)
        assertEquals("own-tmdb", VeraPluginSettings.fromJson(raw.toString(), "another-account").tmdbKey)
        assertEquals("", VeraPluginSettings.fromJson(raw.toString(), "another-account").tvdbKey)
        assertEquals("", VeraPluginSettings.fromJson(raw.toString()).tvdbKey)
        assertEquals("", VeraPluginSettings.fromJson(raw.put("veraBorrowedKey", "invalid").toString(), "member").tvdbKey)
    }

    @Test
    fun pluginSettingsFingerprintMatchesJsUnsignedBase36Hash() {
        // Verified against Node.js:
        // let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; h.toString(36)
        assertEquals("", VeraPluginSettings.fingerprint(""))
        assertEquals("", VeraPluginSettings.fingerprint("   "))
        assertEquals("2p", VeraPluginSettings.fingerprint("a"))
        assertEquals("1bh1fo0", VeraPluginSettings.fingerprint("abc123"))
        assertEquals("fpqgg8", VeraPluginSettings.fingerprint("tmdb_secret_key_01"))
        assertEquals("jcmltc", VeraPluginSettings.fingerprint("  eyJhbGciOiJIUzI1NiJ9.payload.sig  "))
        assertEquals("p3712h", VeraPluginSettings.fingerprint("sk-or-v1-9f8e7d6c5b4a3210"))
    }

    // --- VeraDiskCache tests ---

    @Test
    fun diskCacheReadsWritesTtlExpirySelfHealsAndPrunes() {
        val dir = tmp.newFolder("disk_cache")
        var now = 1_000_000L
        val cache = VeraDiskCache(dir, maxEntries = 3, clock = { now })

        val secretKey = "movie:tt0133093:SecretTitle?api_key=my_secret"
        cache.put(secretKey, JSONObject().put("title", "The Matrix"), ttlMs = 5_000L)
        cache.put("arr", JSONArray().put("a").put("b"), ttlMs = 5_000L)
        cache.put("str", "hello-world", ttlMs = 5_000L)

        // Filenames must be SHA-256 hashes, never embedding raw keys/titles/secrets
        val names = dir.listFiles()!!.map { it.name }
        assertEquals(3, names.size)
        for (name in names) {
            assertTrue(name.matches(Regex("[0-9a-f]{64}\\.[0-9]+\\.json")))
            assertFalse(name.contains("SecretTitle"))
            assertFalse(name.contains("my_secret"))
        }

        assertEquals("The Matrix", cache.getJsonObject(secretKey)?.getString("title"))
        assertEquals("b", cache.getJsonArray("arr")?.getString(1))
        assertEquals("hello-world", cache.getString("str"))
        assertNull(cache.getString(secretKey))

        // TTL expiry deletes file on read
        now += 5_000L
        assertNull(cache.getJsonObject(secretKey))
        assertNull(cache.getJsonArray("arr"))
        assertNull(cache.getString("str"))
        assertEquals(0, dir.listFiles { f -> f.isFile && f.name.endsWith(".json") }!!.size)

        // Corrupt file self-heals and gets deleted on read
        cache.put("corrupt-key", "temp", ttlMs = 5_000L)
        val corruptFile = dir.listFiles { f -> f.isFile && f.name.endsWith(".json") }!!.single()
        corruptFile.writeText("{bad-json")
        assertNull(cache.getString("corrupt-key"))
        assertFalse(corruptFile.exists())

        // Pruning: expired and unreadable files pruned first, then oldest lastModified() (2s steps for 1s mtime FS)
        now = 2_000_000L
        cache.put("k1", "v1", ttlMs = 3_000L) // expires at 2_003_000
        now += 2_000L
        cache.put("k2", "v2", ttlMs = 20_000L) // oldest live
        now += 2_000L
        cache.put("k3", "v3", ttlMs = 20_000L)
        val strayCorrupt = File(dir, "0".repeat(64) + ".json")
        strayCorrupt.writeText("{not valid json")
        now += 2_000L // now = 2_006_000 -> k1 is expired, strayCorrupt is unreadable -> both pruned
        cache.put("k4", "v4", ttlMs = 20_000L)
        assertFalse(strayCorrupt.exists())
        now += 2_000L
        cache.put("k5", "v5", ttlMs = 20_000L) // count=4 > 3 -> pruned to the low-water mark (2): k2, k3 oldest live

        assertNull(cache.getString("k1"))
        assertNull(cache.getString("k2"))
        assertNull(cache.getString("k3"))
        assertEquals("v4", cache.getString("k4"))
        assertEquals("v5", cache.getString("k5"))

        cache.remove("k4")
        assertNull(cache.getString("k4"))
        assertEquals("v5", cache.getString("k5"))
        cache.clear()
        assertNull(cache.getString("k5"))
        assertEquals(0, dir.listFiles()!!.size)
    }

    @Test
    fun diskCachePrunesToLowWaterWithoutParsingLiveEntries() {
        val dir = tmp.newFolder("disk_cache_low_water")
        var now = 10_000_000L
        val cache = VeraDiskCache(dir, maxEntries = 20, clock = { now })
        fun entryFiles() = dir.listFiles { f -> f.isFile && f.name.endsWith(".json") }!!.toList()

        // 2s steps so the mtime order is exact even on a 1s-mtime filesystem
        for (i in 1..20) {
            cache.put("k$i", "v$i", ttlMs = 600_000L)
            now += 2_000L
        }
        assertEquals(20, entryFiles().size)

        // Expiry lives in the name: a prune must not open live entries. Garble the newest live one (k20):
        // a parsing prune would delete it; this one keeps it because it is the newest.
        val k20 = entryFiles().maxByOrNull { it.lastModified() }!!
        val k20Time = k20.lastModified()
        k20.writeText("{garbled")
        k20.setLastModified(k20Time)

        cache.put("k21", "v21", ttlMs = 600_000L) // 21 > 20 -> prune to 18 (90%)
        assertEquals(18, entryFiles().size)
        assertTrue(k20.exists())
        for (i in 1..3) assertNull(cache.getString("k$i"))
        assertEquals("v4", cache.getString("k4"))
        assertEquals("v21", cache.getString("k21"))

        // Low-water mark: the next two writes don't prune, the third does
        now += 2_000L
        cache.put("k22", "v22", ttlMs = 600_000L)
        now += 2_000L
        cache.put("k23", "v23", ttlMs = 600_000L)
        assertEquals(20, entryFiles().size)
        now += 2_000L
        cache.put("k24", "v24", ttlMs = 600_000L)
        assertEquals(18, entryFiles().size)
        assertNull(cache.getString("k4"))

        // Rewriting a key replaces its file instead of adding one
        now += 2_000L
        cache.put("k24", "v24b", ttlMs = 1_200_000L)
        assertEquals(18, entryFiles().size)
        assertEquals("v24b", cache.getString("k24"))
    }

    @Test
    fun diskCacheScansStaleTempFilesAndOlderEntryNames() {
        val dir = tmp.newFolder("disk_cache_scan")
        var now = 50_000_000L

        // An older `<sha256>.json` entry, written by REV 106 before expiry moved into the name
        val first = VeraDiskCache(dir, clock = { now })
        first.put("old", "kept", ttlMs = 60_000L)
        val written = dir.listFiles()!!.single()
        val legacy = File(dir, written.name.substringBefore('.') + ".json")
        assertTrue(written.renameTo(legacy))
        // A legacy entry that's already expired, by its envelope
        val expired = File(dir, "a".repeat(64) + ".json")
        expired.writeText(JSONObject().put("exp", now - 1).put("v", "gone").toString())

        val staleTmp = File(dir, ".tmp.11111111-1111-1111-1111-111111111111")
        staleTmp.writeText("{partial")
        staleTmp.setLastModified(now - 61_000L)
        val freshTmp = File(dir, ".tmp.22222222-2222-2222-2222-222222222222")
        freshTmp.writeText("{writing")
        freshTmp.setLastModified(now - 5_000L)

        now += 1_000L
        val second = VeraDiskCache(dir, clock = { now })
        assertEquals("kept", second.getString("old"))
        assertFalse(legacy.exists())
        assertFalse(expired.exists())
        assertFalse(staleTmp.exists())
        assertTrue(freshTmp.exists())
        val names = dir.listFiles { f -> f.name.endsWith(".json") }!!.map { it.name }
        assertEquals(1, names.size)
        assertTrue(names.single().matches(Regex("[0-9a-f]{64}\\.${50_060_000L}\\.json")))

        // Expiry from the name: an expired entry is dropped without being read
        now += 60_000L
        assertNull(second.getString("old"))
        assertEquals(0, dir.listFiles { f -> f.name.endsWith(".json") }!!.size)
    }

    // --- VeraPosterDedup tests ---

    private fun rgb(r: Int, g: Int, b: Int): Int {
        val cr = r.coerceIn(0, 255)
        val cg = g.coerceIn(0, 255)
        val cb = b.coerceIn(0, 255)
        return (0xFF shl 24) or (cr shl 16) or (cg shl 8) or cb
    }

    private fun makeRichPoster(w: Int, h: Int): IntArray {
        val pixels = IntArray(w * h)
        for (y in 0 until h) {
            for (x in 0 until w) {
                val u = x.toDouble() / w
                val v = y.toDouble() / h
                val base = 128.0 + 70.0 * sin(u * 5.0 + v * 2.0) + 40.0 * sin(v * 9.0)
                val r = (base + 25.0 * u).roundToInt()
                val g = (base - 15.0 * v).roundToInt()
                val b = (base + 30.0 * (1.0 - u)).roundToInt()
                pixels[y * w + x] = rgb(r, g, b)
            }
        }
        return pixels
    }

    @Test
    fun posterDedupMatchesIdenticalGradedAndCroppedCopiesAndRejectsDifferent() {
        val w = 92
        val h = 138
        val orig = makeRichPoster(w, h)
        val origViews = VeraPosterDedup.computeViews(orig, w, h)
        assertNotNull(origViews)
        assertEquals(37, origViews!!.size)

        // Identical
        assertTrue(VeraPosterDedup.areSame(origViews, VeraPosterDedup.computeViews(orig.copyOf(), w, h)))

        // Brightness & contrast shifted copy
        val graded = IntArray(orig.size) { i ->
            val p = orig[i]
            val r = (((p ushr 16) and 0xFF) * 0.65 + 45).roundToInt()
            val g = (((p ushr 8) and 0xFF) * 0.65 + 45).roundToInt()
            val b = ((p and 0xFF) * 0.65 + 45).roundToInt()
            rgb(r, g, b)
        }
        assertTrue(VeraPosterDedup.areSame(origViews, VeraPosterDedup.computeViews(graded, w, h)))

        // Center-cropped ~80% copy (74x110 taken from center of orig)
        val cw = (w * 0.80).roundToInt()
        val ch = (h * 0.80).roundToInt()
        val xOff = (w - cw) / 2
        val yOff = (h - ch) / 2
        val cropped = IntArray(cw * ch)
        for (y in 0 until ch) {
            for (x in 0 until cw) {
                cropped[y * cw + x] = orig[(yOff + y) * w + (xOff + x)]
            }
        }
        val cropViews = VeraPosterDedup.computeViews(cropped, cw, ch)
        assertTrue(VeraPosterDedup.areSame(origViews, cropViews))

        // Completely different pattern (inverted / orthogonal high-freq grid)
        val different = IntArray(w * h)
        for (y in 0 until h) {
            for (x in 0 until w) {
                val checker = if ((x / 6 + y / 6) % 2 == 0) 220 else 30
                val wave = (128 + 90 * sin(x * 0.45 - y * 0.35)).roundToInt()
                val v = (checker + wave) / 2
                different[y * w + x] = rgb(v, 255 - v, v)
            }
        }
        val diffViews = VeraPosterDedup.computeViews(different, w, h)
        assertFalse(VeraPosterDedup.areSame(origViews, diffViews))

        // Invalid dimensions / null checks
        assertNull(VeraPosterDedup.computeViews(IntArray(0), 0, 10))
        assertNull(VeraPosterDedup.computeViews(IntArray(10), 4, 4))
        assertFalse(VeraPosterDedup.areSame(null, origViews))
        assertFalse(VeraPosterDedup.areSame(origViews, emptyList()))
    }
}
