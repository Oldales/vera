package com.notdxbi.dxbi.tv.diagnostics

import android.content.Context
import okhttp3.Cache
import okhttp3.CacheControl
import okhttp3.Call
import okhttp3.ConnectionPool
import okhttp3.Dns
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.brotli.BrotliInterceptor
import okio.Buffer
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.net.Proxy
import java.net.UnknownHostException
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import com.notdxbi.dxbi.tv.playback.CONN_EPOCH_HEADER
import com.notdxbi.dxbi.tv.playback.VeraNetSpeed
import com.notdxbi.dxbi.tv.playback.veraMadeHere

/**
 * Shared HTTP clients across Vera:
 *  - [client] pools connections, dispatcher threads, and TLS sessions for Coil, TMDB/IMDb, Updates, Downloads, and SkipGaps.
 *  - [streamPool] isolates playback/stream-probe connections from [client] so `VeraPlayback.evictAll()` on a flaky
 *    debrid CDN never drops Coil or app-API sockets.
 */
object VeraHttp {
    val client: OkHttpClient by lazy {
        val dispatcher = okhttp3.Dispatcher().apply {
            maxRequests = 64
            maxRequestsPerHost = 12
        }
        OkHttpClient.Builder()
            .dispatcher(dispatcher)
            .connectionPool(ConnectionPool(16, 5, TimeUnit.MINUTES))
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .apply { VeraLab.web?.let(::addInterceptor) }
            .build()
    }

    val streamPool: ConnectionPool by lazy { ConnectionPool() }

    /** [client] for Coil, with each picture's time for the problem log (REV 120); one called off isn't counted */
    val imageClient: OkHttpClient by lazy {
        client.newBuilder().eventListenerFactory {
            object : okhttp3.EventListener() {
                private val since = System.nanoTime()
                private fun done(call: Call, cause: String?) = VeraOpTimes.add("native image load", (System.nanoTime() - since) / 1_000_000,
                    cause != null, VeraOpTimes.siteOf(call.request().url.host, ""), cause)
                private var refused = 0
                override fun responseHeadersEnd(call: Call, response: Response) { refused = response.code.takeIf { it >= 400 } ?: 0 }
                override fun callEnd(call: Call) = done(call, if (refused > 0) VeraOpTimes.causeOf(refused) else null)
                override fun callFailed(call: Call, ioe: IOException) { if (!call.isCanceled()) done(call, VeraOpTimes.causeOf(ioe)) }
            }
        }.build()
    }

    fun newBuilder(): OkHttpClient.Builder = client.newBuilder()

    /**
     * Every client on [streamPool] (link checks, every playback) stamps the sockets it makes: [VeraStreamStamper]. A
     * playback that changes its own listener must keep stamping (`VeraPlayback.http` extends it).
     */
    fun streamClientBuilder(): OkHttpClient.Builder =
        client.newBuilder().connectionPool(streamPool).dns(StreamDns(guarded = false)).eventListenerFactory { VeraStreamStamper() }

    /**
     * What every client on [streamPool] looks names up with. OkHttp only hands a connection on between clients whose DNS is
     * equal, so these are, and the player goes on with the link check's. [guarded]: the check's own, which never finds this
     * device ([localGuard] covers connections that are there already).
     */
    private class StreamDns(private val guarded: Boolean) : Dns {
        override fun lookup(hostname: String): List<InetAddress> {
            if (guarded && isLoopbackHost(hostname)) throw UnknownHostException("Blocked loopback host: $hostname")
            val addrs = Dns.SYSTEM.lookup(hostname)
            if (guarded && addrs.any(::isThisDevice)) throw UnknownHostException("Blocked local address for $hostname")
            return addrs
        }

        override fun equals(other: Any?) = other is StreamDns
        override fun hashCode() = 1
    }

    private fun isThisDevice(address: InetAddress) =
        address.isLoopbackAddress || address.isAnyLocalAddress || address.isLinkLocalAddress

    /** Before a request is sent: the player may have connected to a place that the check may not ask */
    private val localGuard = Interceptor { chain ->
        val route = chain.connection()?.route()
        if (route != null && route.proxy.type() == Proxy.Type.DIRECT && route.socketAddress.address?.let(::isThisDevice) == true) {
            throw UnknownHostException("Blocked local address for ${chain.request().url.host}")
        }
        chain.proceed(chain.request())
    }

    /**
     * (REV 143) Where a [streamPool] socket came from: when it began connecting ([atNs], `System.nanoTime`) and Android's
     * default network then ([handle], its networkHandle; null when unknown). A playback that reuses a socket another
     * client made (a link check's, an earlier playback's) counts its bytes only when that socket was made on the network
     * the playback is measuring (NetBudgetSpec.lean's `connEpoch`, section 15).
     */
    data class VeraConnStamp(val atNs: Long, val handle: Long?)

    private val streamStamps = java.util.WeakHashMap<okhttp3.Connection, VeraConnStamp>()
    @Volatile private var appContext: Context? = null

    /** For the default network's handle: [init], and every playback (the TV doesn't call [init]) */
    fun noteContext(context: Context) {
        if (appContext == null) appContext = context.applicationContext ?: context
    }

    /** The default network's handle now (tests replace it: no Android there) */
    @Volatile internal var handleNow: () -> Long? = { appContext?.let { runCatching { VeraNetSpeed.currentNetwork(it).second }.getOrNull() } }

    /** The stamp of a [streamPool] socket; null for one no stamping client made */
    fun stampOf(connection: okhttp3.Connection): VeraConnStamp? = synchronized(streamStamps) { streamStamps[connection] }

    /**
     * (REV 143) A playback's stream client: it stamps the sockets it makes like every [streamPool] client, also notes each
     * one's network epoch ([epochNow] when it began connecting), and tags every response with its socket's epoch in
     * [CONN_EPOCH_HEADER]: [VeraConnEpochs.epochOf], -1 for a socket whose network can't be known (NetBudgetSpec.lean's
     * `connEpoch`, section 15).
     */
    fun withConnEpochs(builder: OkHttpClient.Builder, epochNow: () -> Int, connEpoch: (own: Int?, stamp: VeraConnStamp?) -> Int): OkHttpClient.Builder {
        val epochs = VeraConnEpochs(epochNow, connEpoch)
        return builder
            .eventListenerFactory { epochs.listener() }
            .addNetworkInterceptor { chain ->
                val c = chain.connection()
                val made = if (c == null) -1 else epochs.epochOf(c)
                chain.proceed(chain.request()).newBuilder().header(CONN_EPOCH_HEADER, made.toString()).build()
            }
    }

    /**
     * (REV 143) A playback client's own notes: the epoch each socket it made began connecting in. Only the socket the call
     * itself connected gets one ([VeraStreamStamper.madeHere]): OkHttp can drop a call's new socket for a pooled one
     * another client made (HTTP/2 coalescing), and that one keeps only its own stamp.
     */
    class VeraConnEpochs(private val epochNow: () -> Int, private val connEpoch: (own: Int?, stamp: VeraConnStamp?) -> Int) {
        private val own = java.util.WeakHashMap<okhttp3.Connection, Int>()

        fun listener(): okhttp3.EventListener = object : VeraStreamStamper() {
            private var connectIn = -1
            override fun connectStart(call: Call, inetSocketAddress: java.net.InetSocketAddress, proxy: java.net.Proxy) {
                super.connectStart(call, inetSocketAddress, proxy)
                // (the attempt that connects is the last one started: its epoch, like its stamp)
                connectIn = epochNow()
            }
            override fun connectionAcquired(call: Call, connection: okhttp3.Connection) {
                if (connectIn >= 0 && madeHere(connection)) synchronized(own) { if (own[connection] == null) own[connection] = connectIn }
                connectIn = -1
                super.connectionAcquired(call, connection)
            }
        }

        /** [connection]'s epoch: [connEpoch] of this client's own note (null for a socket another client made) and its stamp */
        fun epochOf(connection: okhttp3.Connection): Int = connEpoch(synchronized(own) { own[connection] }, stampOf(connection))
    }

    /**
     * Stamps the socket its call connects, when it's acquired (a pooled one keeps its first stamp), and only that one: a
     * call that raced another can be handed a pooled socket instead of its own ([madeHere]).
     */
    open class VeraStreamStamper : okhttp3.EventListener() {
        private var stamp: VeraConnStamp? = null
        private var tls: okhttp3.Handshake? = null
        private var connected = false
        override fun connectStart(call: Call, inetSocketAddress: java.net.InetSocketAddress, proxy: java.net.Proxy) {
            stamp = VeraConnStamp(System.nanoTime(), runCatching { handleNow() }.getOrNull())
            tls = null
            connected = false
        }
        override fun secureConnectEnd(call: Call, handshake: okhttp3.Handshake?) { tls = handshake }
        override fun connectEnd(call: Call, inetSocketAddress: java.net.InetSocketAddress, proxy: java.net.Proxy, protocol: okhttp3.Protocol?) {
            connected = true
        }
        override fun connectFailed(call: Call, inetSocketAddress: java.net.InetSocketAddress, proxy: java.net.Proxy, protocol: okhttp3.Protocol?, ioe: IOException) {
            connected = false
            tls = null
        }

        /** Whether [connection], being acquired, is the socket this call just connected: [veraMadeHere] */
        protected fun madeHere(connection: okhttp3.Connection): Boolean = stamp != null && veraMadeHere(connected, tls,
            connection.handshake(), connection.protocol() != okhttp3.Protocol.HTTP_1_1 && connection.protocol() != okhttp3.Protocol.HTTP_1_0)

        override fun connectionAcquired(call: Call, connection: okhttp3.Connection) {
            val s = stamp
            if (s != null && madeHere(connection)) synchronized(streamStamps) { if (streamStamps[connection] == null) streamStamps[connection] = s }
            stamp = null
            tls = null
            connected = false
        }
    }

    data class VeraCachePolicy(
        val maxAgeSeconds: Int,
        val staleOnErrorSeconds: Int = 0,
    )

    data class VeraHttpResponse(
        val code: Int,
        val body: String,
        val fromCache: Boolean,
        val finalUrl: String,
        /** The phone's older copy, because the request failed */
        val stale: Boolean = false,
    )

    @Volatile private var apiCache: Cache? = null
    @Volatile private var apiCacheDirPath: String? = null
    @Volatile private var _apiClient: OkHttpClient? = null
    /** Set while the cache may still hold addon URLs with config from before REV 107 (see [purgePrivateAddonEntriesOnce]). */
    @Volatile private var privatePurgeMarker: File? = null
    private val apiCacheLock = Any()

    private val fallbackApiClient: OkHttpClient by lazy {
        newBuilder()
            .addInterceptor(BrotliInterceptor)
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(12, TimeUnit.SECONDS)
            .readTimeout(15, TimeUnit.SECONDS)
            .build()
    }

    /**
     * Initializes [apiClient] with a dedicated 32 MB OkHttp disk cache (`vera_api_cache`) sharing [client]'s
     * connection pool and dispatcher without attaching a disk cache to [client] itself (which Coil, Updates,
     * and Downloads use).
     */
    fun init(context: Context) {
        val app = context.applicationContext ?: context
        noteContext(app)
        initApiCacheDir(File(app.cacheDir, "vera_api_cache"), 32L * 1024 * 1024)
    }

    fun initApiCacheDir(dir: File, maxBytes: Long = 32L * 1024 * 1024) {
        val path = dir.absolutePath
        synchronized(apiCacheLock) {
            if (_apiClient != null && apiCacheDirPath == path) return
            runCatching { apiCache?.close() }
            dir.mkdirs()
            val cache = Cache(dir, maxBytes)
            apiCache = cache
            apiCacheDirPath = path
            val marker = File(dir.parentFile ?: dir, "${dir.name}.private-purged")
            privatePurgeMarker = if (marker.exists()) null else marker
            _apiClient = newBuilder()
                .addInterceptor(BrotliInterceptor)
                .cache(cache)
                .followRedirects(false)
                .followSslRedirects(false)
                .connectTimeout(12, TimeUnit.SECONDS)
                .readTimeout(15, TimeUnit.SECONDS)
                .addNetworkInterceptor { chain ->
                    val req = chain.request()
                    val resp = chain.proceed(req)
                    val policy = req.tag(VeraCachePolicy::class.java)
                    val hasAuthHeader = req.header("Authorization") != null
                    val hasSecretQuery = hasSecretQueryParam(req.url)
                    if (hasAuthHeader || hasSecretQuery || isPrivateAddonUrl(req.url)) {
                        return@addNetworkInterceptor resp.newBuilder()
                            .removeHeader("Pragma")
                            .removeHeader("Expires")
                            .header("Cache-Control", "no-store")
                            .build()
                    }
                    if (resp.code == 200 && policy != null && policy.maxAgeSeconds > 0 && req.method.equals("GET", ignoreCase = true)) {
                        val cc = resp.header("Cache-Control").orEmpty().lowercase(Locale.US)
                        if (!cc.contains("no-store") && !cc.contains("private")) {
                            return@addNetworkInterceptor resp.newBuilder()
                                .removeHeader("Pragma")
                                .removeHeader("Expires")
                                .header("Cache-Control", "public, max-age=${policy.maxAgeSeconds}")
                                .build()
                        }
                    }
                    resp
                }
                .build()
        }
    }

    val apiClient: OkHttpClient
        get() = _apiClient ?: fallbackApiClient

    /**
     * True for a Stremio addon URL that has config in its path before the resource (`/<config>/catalog/movie/top.json`,
     * `/<config>/manifest.json`) or any query: addons carry settings and keys there, so such a response is never
     * written to the HTTP disk cache. A plain addon path (`/catalog/movie/top.json`) or a URL that isn't shaped like
     * an addon resource returns false.
     */
    fun isPrivateAddonUrl(url: HttpUrl): Boolean {
        val segs = url.pathSegments
        val last = segs.lastOrNull() ?: return false
        if (!last.endsWith(".json", ignoreCase = true)) return false
        val start = if (last.equals("manifest.json", ignoreCase = true)) {
            segs.size - 1
        } else {
            // resource/type/id.json or resource/type/id/extra.json
            intArrayOf(segs.size - 3, segs.size - 4).firstOrNull { it >= 0 && segs[it] in ADDON_RESOURCES } ?: return false
        }
        return start > 0 || url.querySize > 0
    }

    /** Removes, once per cache directory, entries an older build stored for [isPrivateAddonUrl] URLs. */
    private fun purgePrivateAddonEntriesOnce() {
        val marker = privatePurgeMarker ?: return
        synchronized(apiCacheLock) {
            if (privatePurgeMarker !== marker) return
            privatePurgeMarker = null
            val cache = apiCache ?: return
            runCatching {
                val urls = cache.urls()
                while (urls.hasNext()) {
                    val u = urls.next().toHttpUrlOrNull()
                    if (u == null || isPrivateAddonUrl(u)) urls.remove()
                }
                marker.createNewFile()
            }
        }
    }

    fun evictApiCache() {
        synchronized(apiCacheLock) {
            runCatching { apiCache?.evictAll() }
        }
    }

    private fun readBodyBounded(call: Call, response: Response, maxBytes: Long): String {
        val body = response.body ?: return ""
        val cl = body.contentLength()
        if (cl > maxBytes) {
            call.cancel()
            throw IOException("Response exceeded byte limit")
        }
        val source = body.source()
        val buffer = Buffer()
        var total = 0L
        while (total <= maxBytes) {
            val read = source.read(buffer, minOf(8192L, maxBytes + 1L - total))
            if (read == -1L) break
            total += read
        }
        if (total > maxBytes) {
            call.cancel()
            throw IOException("Response exceeded byte limit")
        }
        val charset = runCatching { body.contentType()?.charset(Charsets.UTF_8) }.getOrNull() ?: Charsets.UTF_8
        return buffer.readString(charset)
    }

    private fun buildApiCallClient(base: OkHttpClient, timeoutMs: Int): OkHttpClient {
        val ms = timeoutMs.coerceIn(500, 60_000).toLong()
        return base.newBuilder()
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(ms, TimeUnit.MILLISECONDS)
            .readTimeout(ms, TimeUnit.MILLISECONDS)
            .callTimeout(ms, TimeUnit.MILLISECONDS)
            .build()
    }

    private fun tryStaleCache(
        http: OkHttpClient,
        urls: List<HttpUrl>,
        staleSeconds: Int,
        maxBytes: Long,
    ): VeraHttpResponse? {
        if (staleSeconds <= 0) return null
        val staleControl = CacheControl.Builder()
            .onlyIfCached()
            .maxStale(staleSeconds, TimeUnit.SECONDS)
            .build()
        for (u in urls.distinct()) {
            val req = Request.Builder()
                .url(u)
                .cacheControl(staleControl)
                .build()
            val call = http.newCall(req)
            try {
                call.execute().use { resp ->
                    if (resp.code == 200) {
                        val body = readBodyBounded(call, resp, maxBytes)
                        return VeraHttpResponse(
                            code = 200,
                            body = body,
                            fromCache = true,
                            finalUrl = u.toString(),
                            stale = true,
                        )
                    }
                }
            } catch (_: IOException) {
            }
        }
        return null
    }

    /**
     * Performs a cached HTTP/HTTPS GET request using [apiClient], manually following up to [maxRedirects]
     * HTTP/HTTPS redirects while forwarding custom [headers] ONLY to the exact origin `(scheme, host, port)`.
     * Throws [IOException] if the response body exceeds [maxBytes]. Falls back to stale cache on network/5xx
     * errors when `policy.staleOnErrorSeconds > 0` and `!forceNetwork` (or [staleOnForcedError]: a forced refresh
     * that fails keeps the last answer, as Home's rows do on a bad connection).
     */
    fun getCached(
        url: String,
        policy: VeraCachePolicy = VeraCachePolicy(0, 0),
        headers: Map<String, String> = emptyMap(),
        forceNetwork: Boolean = false,
        timeoutMs: Int = 12_000,
        maxBytes: Long = 4L * 1024 * 1024,
        clientOverride: OkHttpClient? = null,
        maxRedirects: Int = 5,
        staleOnForcedError: Boolean = false,
        onCall: ((okhttp3.Call) -> Unit)? = null,
        isCallerCancelled: (() -> Boolean)? = null,
        onFailureCause: ((String?) -> Unit)? = null,
    ): VeraHttpResponse? = timed(url) { why ->
        getCachedNow(url, policy, headers, forceNetwork, timeoutMs, maxBytes, clientOverride, maxRedirects, staleOnForcedError, why, onCall, isCallerCancelled)
            .also { if (it == null) onFailureCause?.invoke(why.cause) }
    }

    /** REV 121: why a request had no answer of its own, for the problem log: one of its fixed words, or an HTTP status */
    private class Why(var cause: String? = null, /** Where a redirect led: its answer, not the first address's */ var host: String? = null, var canceled: Boolean = false)

    /** REV 120: a request's time and whether it failed, for the problem log (the kind of request only) */
    private fun timed(url: String, request: (Why) -> VeraHttpResponse?): VeraHttpResponse? {
        val since = System.nanoTime()
        val why = Why()
        var answer: VeraHttpResponse? = null
        try {
            return request(why).also { answer = it }
        } finally {
            val got = answer
            val address = url.trim().toHttpUrlOrNull()
            // (the phone's own copy isn't a request; a canceled caller's thread is interrupted: not a failed one)
            if (address != null && !why.canceled && (got?.fromCache != true || got.stale) && (got != null || !Thread.currentThread().isInterrupted)) {
                val kind = VeraOpTimes.kindOf(address.host, address.pathSegments)
                val failed = got == null || got.stale || (got.code >= 400 && !VeraOpTimes.catalogMiss(address.host, address.pathSegments, got.code))
                val ms = (System.nanoTime() - since) / 1_000_000
                // (REV 122: one that took 10 s or more has its own entry, as a call has)
                if (ms >= 10_000) VeraOpTimes.note(if (failed) "failed" else "waiting", kind, ms)
                VeraOpTimes.add(kind, ms, failed,
                    if (failed) VeraOpTimes.siteOf(why.host ?: address.host, kind) else null,
                    if (failed) why.cause ?: VeraOpTimes.causeOf(got?.code ?: 0) else null)
            }
        }
    }

    private fun getCachedNow(
        url: String,
        policy: VeraCachePolicy,
        headers: Map<String, String>,
        forceNetwork: Boolean,
        timeoutMs: Int,
        maxBytes: Long,
        clientOverride: OkHttpClient?,
        maxRedirects: Int,
        staleOnForcedError: Boolean,
        why: Why,
        onCall: ((okhttp3.Call) -> Unit)? = null,
        isCallerCancelled: (() -> Boolean)? = null,
    ): VeraHttpResponse? {
        val origin = url.trim().toHttpUrlOrNull() ?: return null
        if (origin.scheme != "http" && origin.scheme != "https") return null
        if (clientOverride == null) purgePrivateAddonEntriesOnce()
        val http = buildApiCallClient(clientOverride ?: apiClient, timeoutMs)
        val privateOrigin = isPrivateAddonUrl(origin)
        // An addon URL with config is never cached, so it has no stale copy to fall back on
        val staleSeconds = if (privateOrigin) 0 else policy.staleOnErrorSeconds
        val staleOk = (!forceNetwork || staleOnForcedError) && staleSeconds > 0
        var cur = origin
        repeat(maxRedirects + 1) {
            if (cur.scheme != "http" && cur.scheme != "https") return null
            val rb = Request.Builder().url(cur).tag(VeraCachePolicy::class.java, policy)
            if (privateOrigin || isPrivateAddonUrl(cur)) {
                rb.cacheControl(NO_STORE)
            } else if (forceNetwork) {
                rb.cacheControl(CacheControl.FORCE_NETWORK)
            }
            if (headers.isNotEmpty() && isSameOrigin(origin, cur)) {
                for ((k, v) in headers) {
                    val key = k.trim()
                    if (key.isEmpty() || '\r' in key || '\n' in key || '\r' in v || '\n' in v) continue
                    rb.header(key, v)
                }
            }
            val call = http.newCall(rb.build())
            onCall?.invoke(call)
            if (isCallerCancelled?.invoke() == true) {
                why.canceled = true
                return null
            }
            try {
                call.execute().use { resp ->
                    val code = resp.code
                    if (code in REDIRECT_CODES) {
                        why.cause = "bad redirect"
                        val loc = resp.header("Location")?.trim()?.takeIf { it.isNotEmpty() } ?: return null
                        val next = cur.resolve(loc) ?: return null
                        if (next.scheme != "http" && next.scheme != "https") return null
                        if (isSchemeDowngrade(cur, next)) return null
                        cur = next
                        why.host = next.host
                        return@use
                    }
                    why.cause = null
                    if (code in 500..599 && staleOk) {
                        why.cause = VeraOpTimes.causeOf(code)
                        resp.close()
                        return tryStaleCache(http, listOf(cur, origin), staleSeconds, maxBytes)
                            ?: VeraHttpResponse(code, "", fromCache = false, finalUrl = cur.toString())
                    }
                    val body = readBodyBounded(call, resp, maxBytes)
                    val fromCache = resp.cacheResponse != null && resp.networkResponse == null
                    return VeraHttpResponse(
                        code = code,
                        body = body,
                        fromCache = fromCache,
                        finalUrl = cur.toString(),
                    )
                }
            } catch (e: IOException) {
                if (e.message == "Response exceeded byte limit") throw e
                if (isCallerCancelled?.invoke() == true) {
                    why.canceled = true
                    return null
                }
                why.cause = VeraOpTimes.causeOf(e)
                if (staleOk) {
                    tryStaleCache(http, listOf(cur, origin), staleSeconds, maxBytes)?.let { return it }
                }
                return null
            }
        }
        return null
    }

    /**
     * Performs an uncached HTTP/HTTPS JSON POST request without leaking URLs or secrets, enforcing bounded body
     * reads and blocking non-HTTP(S) redirects.
     */
    fun postJson(
        url: String,
        jsonBody: String,
        headers: Map<String, String> = emptyMap(),
        timeoutMs: Int = 6_000,
        maxBytes: Long = 2L * 1024 * 1024,
        clientOverride: OkHttpClient? = null,
        maxRedirects: Int = 3,
    ): VeraHttpResponse? = timed(url) { why -> postJsonNow(url, jsonBody, headers, timeoutMs, maxBytes, clientOverride, maxRedirects, why) }

    private fun postJsonNow(
        url: String,
        jsonBody: String,
        headers: Map<String, String>,
        timeoutMs: Int,
        maxBytes: Long,
        clientOverride: OkHttpClient?,
        maxRedirects: Int,
        why: Why,
    ): VeraHttpResponse? {
        val origin = url.trim().toHttpUrlOrNull() ?: return null
        if (origin.scheme != "http" && origin.scheme != "https") return null
        val http = buildApiCallClient(clientOverride ?: apiClient, timeoutMs)
        val mediaType = "application/json; charset=utf-8".toMediaType()
        var cur = origin
        repeat(maxRedirects + 1) {
            if (cur.scheme != "http" && cur.scheme != "https") return null
            val rb = Request.Builder().url(cur).post(jsonBody.toRequestBody(mediaType))
            if (headers.isNotEmpty() && isSameOrigin(origin, cur)) {
                for ((k, v) in headers) {
                    val key = k.trim()
                    if (key.isEmpty() || '\r' in key || '\n' in key || '\r' in v || '\n' in v) continue
                    rb.header(key, v)
                }
            }
            val call = http.newCall(rb.build())
            try {
                call.execute().use { resp ->
                    val code = resp.code
                    if (code == 307 || code == 308) {
                        why.cause = "bad redirect"
                        val loc = resp.header("Location")?.trim()?.takeIf { it.isNotEmpty() } ?: return null
                        val next = cur.resolve(loc) ?: return null
                        if (next.scheme != "http" && next.scheme != "https") return null
                        if (isSchemeDowngrade(cur, next)) return null
                        cur = next
                        why.host = next.host
                        return@use
                    }
                    why.cause = null
                    val body = readBodyBounded(call, resp, maxBytes)
                    return VeraHttpResponse(
                        code = code,
                        body = body,
                        fromCache = false,
                        finalUrl = cur.toString(),
                    )
                }
            } catch (e: IOException) {
                why.cause = VeraOpTimes.causeOf(e)
                if (e.message == "Response exceeded byte limit") throw e
                return null
            }
        }
        return null
    }

    /**
     * Checks reachability of an HTTP/HTTPS resource (such as an episode thumbnail) with `Range: bytes=0-0`
     * while following up to [maxRedirects] HTTP/HTTPS redirects and returning true on any `2xx` status.
     */
    fun headOrRangeCheck(
        url: String,
        timeoutMs: Int = 10_000,
        clientOverride: OkHttpClient? = null,
        maxRedirects: Int = 5,
    ): Boolean = headOrRangeProbe(url, timeoutMs, clientOverride, maxRedirects) == true

    /**
     * [headOrRangeCheck] that tells an answer from none: true on a `2xx`, false on another answer or a link
     * that can't be fetched, null when the request failed or timed out (worth asking again later).
     */
    fun headOrRangeProbe(
        url: String,
        timeoutMs: Int = 10_000,
        clientOverride: OkHttpClient? = null,
        maxRedirects: Int = 5,
    ): Boolean? {
        val origin = url.trim().toHttpUrlOrNull() ?: return false
        if (origin.scheme != "http" && origin.scheme != "https") return false
        val http = buildApiCallClient(clientOverride ?: apiClient, timeoutMs)
        var cur = origin
        repeat(maxRedirects + 1) {
            if (cur.scheme != "http" && cur.scheme != "https") return false
            val req = Request.Builder()
                .url(cur)
                .header("Range", "bytes=0-0")
                .build()
            val call = http.newCall(req)
            try {
                call.execute().use { resp ->
                    val code = resp.code
                    if (code in REDIRECT_CODES) {
                        val loc = resp.header("Location")?.trim()?.takeIf { it.isNotEmpty() } ?: return false
                        val next = cur.resolve(loc) ?: return false
                        if (next.scheme != "http" && next.scheme != "https") return false
                        if (isSchemeDowngrade(cur, next)) return false
                        cur = next
                        return@use
                    }
                    if (code in 200..299) {
                        call.cancel()
                        return true
                    }
                    return false
                }
            } catch (_: IOException) {
                return null
            }
        }
        return false
    }

    /**
     * Issues a GET request following up to [maxRedirects] HTTP redirects manually so custom [headers]
     * (such as addon proxyHeaders / cookies) are sent ONLY to the original scheme/host/port.
     * The caller owns closing the returned [Response].
     */
    fun sameOriginGet(
        startUrl: String,
        headers: Map<String, String> = emptyMap(),
        range: String? = null,
        connectTimeoutMs: Long = 10_000L,
        readTimeoutMs: Long = 15_000L,
        maxRedirects: Int = 5,
    ): Response? {
        val origin = startUrl.toHttpUrlOrNull() ?: return null
        var cur = origin
        val http = newBuilder()
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(connectTimeoutMs, TimeUnit.MILLISECONDS)
            .readTimeout(readTimeoutMs, TimeUnit.MILLISECONDS)
            .build()
        repeat(maxRedirects + 1) {
            if (cur.scheme != "http" && cur.scheme != "https") return null
            val req = Request.Builder().url(cur).apply {
                if (cur.scheme == origin.scheme && cur.host.equals(origin.host, ignoreCase = true) && cur.port == origin.port) {
                    headers.forEach { (k, v) -> header(k, v) }
                }
                if (range != null) header("Range", range)
            }.build()
            val response = http.newCall(req).execute()
            if (response.code in 300..399) {
                val loc = response.header("Location")
                response.close()
                if (loc.isNullOrEmpty()) return null
                val next = cur.resolve(loc) ?: return null
                if (isSchemeDowngrade(cur, next)) return null
                cur = next
                return@repeat
            }
            return response
        }
        return null
    }

    data class ProbeResult(
        val reason: String,
        val resolvedUrl: String? = null,
        val status: Int = 0,
        val total: Long = 0L,
        val type: String = "",
        val start: String = "",
    ) {
        fun toJson(): String = JSONObject()
            .put("reason", reason)
            .put("resolvedUrl", resolvedUrl ?: JSONObject.NULL)
            .put("status", status)
            .put("total", total)
            .put("type", type)
            .put("start", start)
            .toString()
    }

    private val CONTENT_RANGE_TOTAL = Regex("""bytes\s+\d+-\d+/(\d+)""", RegexOption.IGNORE_CASE)
    private val MPD_ROOT = Regex("""<(?:[\w-]+:)?MPD[\s>]""")
    private val NUMERIC_IPV4_LIKE = Regex("""^(?:0x[0-9a-f]+|\d+)(?:\.(?:0x[0-9a-f]+|\d+)){0,3}$""")
    private val REDIRECT_CODES = setOf(301, 302, 303, 307, 308)
    private val ADDON_RESOURCES = setOf("catalog", "meta", "stream", "subtitles", "addon_catalog")
    private val NO_STORE: CacheControl = CacheControl.Builder().noCache().noStore().build()
    private val FORBIDDEN_PROBE_HEADERS = setOf("range", "host", "content-length")
    private val SECRET_QUERY_PARAMS = setOf(
        "api_key",
        "apikey",
        "token",
        "key",
        "auth",
        "access_token",
        "secret",
        "password",
        "sig",
        "signature",
    )
    private val STRICT_DECIMAL_IPV4 = Regex("""^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$""")

    internal fun hasSecretQueryParam(url: HttpUrl): Boolean =
        url.queryParameterNames.any { it.lowercase(Locale.US) in SECRET_QUERY_PARAMS }

    private val probeExecutor = Executors.newFixedThreadPool(4) { r ->
        Thread(r, "vera-probe").apply { isDaemon = true }
    }

    private val probeLoopbackClient: OkHttpClient by lazy {
        streamClientBuilder()
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(6, TimeUnit.SECONDS)
            .readTimeout(6, TimeUnit.SECONDS)
            .build()
    }

    internal val probeBaseClient: OkHttpClient by lazy {
        probeLoopbackClient.newBuilder()
            .dns(StreamDns(guarded = true))
            .addNetworkInterceptor(localGuard)
            .build()
    }

    fun isLoopbackHost(host: String): Boolean {
        val h = host.trim().trimStart('[').trimEnd(']').trimEnd('.').lowercase(Locale.US)
        if (h.isEmpty()) return true
        if (h == "localhost" ||
            h.endsWith(".localhost") ||
            h == "::" ||
            h == "0:0:0:0:0:0:0:0" ||
            h == "::1" ||
            h == "0:0:0:0:0:0:0:1" ||
            h == "0.0.0.0" ||
            h.startsWith("127.") ||
            h.startsWith("169.254.") ||
            h.startsWith("fe80:") ||
            h.startsWith("::ffff:127.") ||
            h.startsWith("::ffff:0.0.0.0") ||
            h.startsWith("::ffff:169.254.")
        ) return true
        // Reject shorthand/integer/hex/octal IPv4 forms (e.g., 127.1, 0x7f000001, 2130706433, 0177.0.0.1)
        if (NUMERIC_IPV4_LIKE.matches(h)) {
            val parts = h.split('.')
            val standardDecimal = parts.size == 4 && parts.all { p -> !p.startsWith("0x") && !(p.length > 1 && p.startsWith('0')) }
            if (!standardDecimal) return true
        }
        // Check alternate IPv6 notations (e.g. [0:0::1], [::ffff:7f00:1]) without DNS lookup
        if (':' in h) {
            val withoutZone = h.substringBefore('%')
            if (withoutZone.isEmpty() || !withoutZone.all { it in '0'..'9' || it in 'a'..'f' || it == ':' || it == '.' }) return true
            val parsed = runCatching { InetAddress.getByName(withoutZone) }.getOrNull() ?: return true
            if (parsed.isLoopbackAddress || parsed.isAnyLocalAddress || parsed.isLinkLocalAddress) return true
        }
        return false
    }

    fun isLoopbackUrl(url: String?): Boolean {
        val host = url?.trim()?.toHttpUrlOrNull()?.host ?: return false
        return isLoopbackHost(host)
    }

    private fun isPrivateOrLocalIpv4Bytes(b0: Int, b1: Int, b2: Int, b3: Int): Boolean {
        if (b0 == 0) return true // 0.0.0.0/8 unspecified
        if (b0 == 10) return true // 10.0.0.0/8 RFC 1918
        if (b0 == 100 && (b1 and 0xC0) == 64) return true // 100.64.0.0/10 CGNAT
        if (b0 == 127) return true // 127.0.0.0/8 loopback
        if (b0 == 169 && b1 == 254) return true // 169.254.0.0/16 link-local / metadata
        if (b0 == 172 && (b1 and 0xF0) == 16) return true // 172.16.0.0/12 RFC 1918
        if (b0 == 192 && b1 == 168) return true // 192.168.0.0/16 RFC 1918
        if (b0 == 192 && b1 == 0 && b2 == 0) return true // 192.0.0.0/24 IETF protocol assignments
        if (b0 == 198 && (b1 == 18 || b1 == 19)) return true // 198.18.0.0/15 benchmarking
        if ((b0 and 0xF0) == 224) return true // 224.0.0.0/4 multicast
        if ((b0 and 0xF0) == 240) return true // 240.0.0.0/4 reserved / broadcast (incl. 255.255.255.255)
        return false
    }

    fun isPrivateOrLocalAddress(addr: InetAddress): Boolean {
        if (addr.isLoopbackAddress || addr.isAnyLocalAddress || addr.isLinkLocalAddress ||
            addr.isSiteLocalAddress || addr.isMulticastAddress
        ) return true
        val bytes = addr.address
        if (bytes.size == 4) {
            return isPrivateOrLocalIpv4Bytes(
                bytes[0].toInt() and 0xFF,
                bytes[1].toInt() and 0xFF,
                bytes[2].toInt() and 0xFF,
                bytes[3].toInt() and 0xFF,
            )
        }
        if (bytes.size == 16) {
            val b0 = bytes[0].toInt() and 0xFF
            // Unique local addresses fc00::/7
            if ((b0 and 0xFE) == 0xFC) return true
            // IPv4-mapped IPv6 ::ffff:0:0/96
            val isV4Mapped = (0..9).all { bytes[it].toInt() == 0 } &&
                (bytes[10].toInt() and 0xFF) == 0xFF &&
                (bytes[11].toInt() and 0xFF) == 0xFF
            if (isV4Mapped) {
                return isPrivateOrLocalIpv4Bytes(
                    bytes[12].toInt() and 0xFF,
                    bytes[13].toInt() and 0xFF,
                    bytes[14].toInt() and 0xFF,
                    bytes[15].toInt() and 0xFF,
                )
            }
            // NAT64 well-known prefix 64:ff9b::/96
            val isNat64 = (bytes[0].toInt() and 0xFF) == 0x00 &&
                (bytes[1].toInt() and 0xFF) == 0x64 &&
                (bytes[2].toInt() and 0xFF) == 0xFF &&
                (bytes[3].toInt() and 0xFF) == 0x9B &&
                (4..11).all { bytes[it].toInt() == 0 }
            if (isNat64) {
                return isPrivateOrLocalIpv4Bytes(
                    bytes[12].toInt() and 0xFF,
                    bytes[13].toInt() and 0xFF,
                    bytes[14].toInt() and 0xFF,
                    bytes[15].toInt() and 0xFF,
                )
            }
        }
        return false
    }

    fun isPrivateOrLocalHost(host: String): Boolean {
        if (isLoopbackHost(host)) return true
        val h = host.trim().trimStart('[').trimEnd(']').trimEnd('.').lowercase(Locale.US)
        if (h.isEmpty()) return true
        STRICT_DECIMAL_IPV4.matchEntire(h)?.let { m ->
            val octets = (1..4).map { m.groupValues[it].toIntOrNull() ?: return true }
            if (octets.any { it !in 0..255 }) return true
            return isPrivateOrLocalIpv4Bytes(octets[0], octets[1], octets[2], octets[3])
        }
        if (':' in h) {
            val withoutZone = h.substringBefore('%')
            val parsed = runCatching { InetAddress.getByName(withoutZone) }.getOrNull() ?: return true
            return isPrivateOrLocalAddress(parsed)
        }
        return false
    }

    internal fun publicOnlyDns(delegate: Dns = Dns.SYSTEM): Dns = object : Dns {
        override fun lookup(hostname: String): List<InetAddress> {
            if (isPrivateOrLocalHost(hostname)) throw UnknownHostException("Blocked private/local host: $hostname")
            val addrs = delegate.lookup(hostname)
            if (addrs.isEmpty()) throw UnknownHostException("No addresses for $hostname")
            for (addr in addrs) {
                if (isPrivateOrLocalAddress(addr)) {
                    throw UnknownHostException("Blocked private/local address for $hostname")
                }
            }
            return addrs
        }
    }

    /**
     * Issues a GET request to a public HTTP/HTTPS resource (such as an external subtitle download),
     * blocking private/loopback/link-local/CGNAT IPs on every hop (including DNS-pinned addresses),
     * forbidding HTTPS -> HTTP downgrades, and capping redirects at [maxRedirects].
     */
    internal fun publicGet(
        startUrl: String,
        maxRedirects: Int = 5,
        connectTimeoutMs: Long = 20_000L,
        readTimeoutMs: Long = 60_000L,
        clientOverride: OkHttpClient? = null,
        dnsDelegate: Dns = Dns.SYSTEM,
        allowSameOriginPrivate: HttpUrl? = null,
        consume: (Call, Response) -> Boolean,
    ): Boolean {
        val origin = startUrl.trim().toHttpUrlOrNull() ?: return false
        if (origin.scheme != "http" && origin.scheme != "https") return false
        val samePrivateOrigin = allowSameOriginPrivate != null &&
            isSameOrigin(allowSameOriginPrivate, origin) &&
            isPrivateOrLocalHost(origin.host)
        if (!samePrivateOrigin && isPrivateOrLocalHost(origin.host)) return false
        val base = clientOverride ?: client
        val http = base.newBuilder()
            .followRedirects(false)
            .followSslRedirects(false)
            .dns(if (samePrivateOrigin) dnsDelegate else publicOnlyDns(dnsDelegate))
            .connectTimeout(connectTimeoutMs, TimeUnit.MILLISECONDS)
            .readTimeout(readTimeoutMs, TimeUnit.MILLISECONDS)
            .build()
        val effectiveMaxRedirects = if (samePrivateOrigin) 0 else maxRedirects
        var cur = origin
        var hops = 0
        while (true) {
            if (cur.scheme != "http" && cur.scheme != "https") return false
            if (!samePrivateOrigin && isPrivateOrLocalHost(cur.host)) return false
            val call = http.newCall(Request.Builder().url(cur).build())
            call.execute().use { resp ->
                if (resp.code in REDIRECT_CODES) {
                    if (hops >= effectiveMaxRedirects) return false
                    val loc = resp.header("Location")?.trim()?.takeIf { it.isNotEmpty() } ?: return false
                    val next = cur.resolve(loc) ?: return false
                    if (next.scheme != "http" && next.scheme != "https") return false
                    if (isSchemeDowngrade(cur, next)) return false
                    if (isPrivateOrLocalHost(next.host)) return false
                    cur = next
                    hops++
                    return@use
                }
                return consume(call, resp)
            }
        }
    }

    fun isSameOrigin(a: HttpUrl, b: HttpUrl): Boolean =
        a.scheme.equals(b.scheme, ignoreCase = true) &&
            a.host.equals(b.host, ignoreCase = true) &&
            a.port == b.port

    /** True when a redirect downgrades from `https://` to a non-HTTPS scheme such as `http://`. */
    fun isSchemeDowngrade(from: HttpUrl, to: HttpUrl): Boolean =
        from.scheme.equals("https", ignoreCase = true) && !to.scheme.equals("https", ignoreCase = true)

    /**
     * What the plugin may ask through the app ([Bridge.veraFetch]): OpenRouter's two endpoints and TheTVDB's API. Asked
     * from the page, each request waited on the browser's permission check first (neither lets it be remembered).
     */
    private val PAGE_FETCH_ALLOWED = listOf(
        "https://openrouter.ai/api/alpha/decisions",
        "https://openrouter.ai/api/v1/chat/completions",
        "https://api4.thetvdb.com/v4/",
        "https://v3.sg.media-imdb.com/suggestion/",
    )
    private val PAGE_FETCH_HEADERS = setOf("authorization", "content-type", "accept")
    private const val PAGE_FETCH_MAX_HEADER_VALUE = 4096 // TheTVDB v4 JWT Bearer headers exceed 1100 chars
    private const val PAGE_FETCH_MAX_BYTES = 4L * 1024 * 1024

    internal fun pageFetchHeaderAllowed(name: String, value: String): Boolean =
        name.lowercase(Locale.US) in PAGE_FETCH_HEADERS &&
            value.length <= PAGE_FETCH_MAX_HEADER_VALUE &&
            '\r' !in value &&
            '\n' !in value

    /** Whether the page may ask for [url] through the app: an exact OpenRouter endpoint, or under TheTVDB's API */
    fun pageFetchAllowed(url: String): Boolean {
        val u = url.toHttpUrlOrNull() ?: return false
        if (u.scheme != "https" || u.username.isNotEmpty() || u.password.isNotEmpty() || u.port != 443) return false
        val plain = "https://${u.host}${u.encodedPath}"
        return PAGE_FETCH_ALLOWED.any {
            if (it.endsWith("/")) {
                plain.startsWith(it) && (u.host == "api4.thetvdb.com" || (u.host == "v3.sg.media-imdb.com" && u.query == null))
            } else {
                plain == it && u.query == null
            }
        }
    }

    /**
     * Sends the plugin's request for [url] (GET, or POST with [body]) with its [headers] (Authorization, Content-Type
     * and Accept only), and hands [done] the status and the answer's text (status 0: no answer in [timeoutMs] or no
     * connection; -1: not allowed). With an [id], [cancel] can call it off while it's on its way (M2: a stream check
     * turned off or cleared stops its OpenRouter POST, not only the page's wait for it).
     */
    fun pageFetchAsync(method: String, url: String, headers: Map<String, String>, body: String?, timeoutMs: Int, id: String? = null, done: (Int, String) -> Unit) {
        val m = method.uppercase(Locale.US)
        val imdbPost = url.toHttpUrlOrNull()?.host == "v3.sg.media-imdb.com" && m != "GET"
        if (!pageFetchAllowed(url) || imdbPost || (m != "GET" && m != "POST") || (body?.length ?: 0) > 2_000_000) {
            done(-1, "")
            return
        }
        val req = try {
            val rb = Request.Builder().url(url)
            for ((k, v) in headers) {
                if (!pageFetchHeaderAllowed(k, v)) continue
                rb.header(k, v)
            }
            if (url.startsWith("https://openrouter.ai/")) rb.header("HTTP-Referer", "https://github.com/Oldales/vera").header("X-Title", "Vera")
            if (m == "POST") rb.post((body ?: "").toRequestBody((headers.entries.firstOrNull { it.key.equals("content-type", true) }?.value ?: "application/json").toMediaType()))
            rb.build()
        } catch (_: IllegalArgumentException) {
            done(-1, "")
            return
        }
        val ms = timeoutMs.coerceIn(1_000, 60_000).toLong()
        val call = client.newBuilder().callTimeout(ms, TimeUnit.MILLISECONDS).followRedirects(false).followSslRedirects(false).build().newCall(req)
        if (id != null) trackPageCall(id, call)
        call.enqueue(object : okhttp3.Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (id != null) untrackPageCall(id, call)
                done(0, "")
            }
            override fun onResponse(call: Call, response: Response) {
                val text = try {
                    response.use { readBodyBounded(call, it, PAGE_FETCH_MAX_BYTES) }
                } catch (_: Exception) {
                    done(0, "")
                    return
                } finally {
                    if (id != null) untrackPageCall(id, call)
                }
                done(response.code, text)
            }
        })
    }

    // (M2) The page's requests still on their way, by the page's id for each (Bridge.veraFetch)
    private val pageCalls = java.util.concurrent.ConcurrentHashMap<String, Call>()

    internal fun trackPageCall(id: String, call: Call) {
        pageCalls[id] = call
        // (bounded: a page that reloads starts its ids again, and an answer it never waited for leaves none behind)
        if (pageCalls.size > 256) pageCalls.entries.firstOrNull { it.value !== call }?.let { pageCalls.remove(it.key, it.value) }
    }

    /** Forgets [id]'s request once it has ended, unless a newer one took the same id */
    internal fun untrackPageCall(id: String, call: Call) {
        pageCalls.remove(id, call)
    }

    /** Calls off the page's request [id] (Bridge.veraFetchCancel); false when it had already ended or never began */
    fun cancel(id: String): Boolean {
        val call = pageCalls.remove(id) ?: return false
        call.cancel()
        return true
    }

    fun probeStreamAsync(
        url: String,
        headers: Map<String, String> = emptyMap(),
        timeoutMs: Int = 5500,
        allowLoopback: Boolean = false,
        callback: (ProbeResult) -> Unit,
    ) {
        probeExecutor.execute {
            val res = try {
                probeStream(url, headers, timeoutMs, allowLoopback = allowLoopback)
            } catch (_: Throwable) {
                ProbeResult("", null, 0)
            }
            callback(res)
        }
    }

    fun probeStream(
        url: String,
        headers: Map<String, String> = emptyMap(),
        timeoutMs: Int = 5500,
        allowLoopback: Boolean = false,
        clientOverride: OkHttpClient? = null,
    ): ProbeResult {
        val initial = url.trim().toHttpUrlOrNull() ?: return ProbeResult("", null, 0)
        if (initial.scheme !in setOf("http", "https")) return ProbeResult("", null, 0)
        if (!allowLoopback && isLoopbackHost(initial.host)) return ProbeResult("", null, 0)

        val totalBudgetMs = timeoutMs.coerceIn(500, 15_000).toLong()
        val deadlineNs = System.nanoTime() + totalBudgetMs * 1_000_000L
        val probeClient = (clientOverride ?: if (allowLoopback) probeLoopbackClient else probeBaseClient).newBuilder()
            .followRedirects(false)
            .followSslRedirects(false)
            .build()

        var current = initial
        var hops = 0
        val maxRedirects = 8
        try {
            while (true) {
                val remainingMs = (deadlineNs - System.nanoTime()) / 1_000_000L
                if (remainingMs <= 0L) return ProbeResult(PROBE_TIMEOUT, null, 0)
                val req = Request.Builder()
                    .url(current)
                    .header("Range", "bytes=0-511")
                if (headers.isNotEmpty() && isSameOrigin(initial, current)) {
                    for ((k, v) in headers) {
                        val key = k.trim()
                        if (key.isEmpty() || key.lowercase(Locale.US) in FORBIDDEN_PROBE_HEADERS) continue
                        if ('\r' in key || '\n' in key || '\r' in v || '\n' in v) continue
                        req.header(key, v)
                    }
                }
                var nextUrl: HttpUrl? = null
                val call = probeClient.newCall(req.build())
                call.timeout().timeout(remainingMs, TimeUnit.MILLISECONDS)
                call.execute().use { resp ->
                    val code = resp.code
                    if (code in REDIRECT_CODES) {
                        val loc = resp.header("Location")?.trim()?.takeIf { it.isNotEmpty() }
                            ?: return ProbeResult("", null, code)
                        if (hops >= maxRedirects) return ProbeResult("", null, code)
                        val resolved = current.resolve(loc) ?: return ProbeResult("", null, code)
                        if (resolved.scheme !in setOf("http", "https")) return ProbeResult("", null, code)
                        if (isSchemeDowngrade(current, resolved)) return ProbeResult("", null, code)
                        if (!allowLoopback && isLoopbackHost(resolved.host)) return ProbeResult("", null, code)
                        nextUrl = resolved
                    } else {
                        val finalUrl = if (hops > 0 || current != initial) current.toString() else null
                        if (code == 416) return ProbeResult("a short clip", null, code)
                        val rawCt = resp.header("Content-Type") ?: ""
                        if (code in 400..599) return ProbeResult("dead (HTTP $code)", null, code, 0L, rawCt, "")
                        if (code !in 200..299) return ProbeResult("", null, code)

                        val ct = rawCt.lowercase(Locale.US)
                        val cl = resp.header("Content-Length")?.trim()?.toLongOrNull()
                        // (a short answer is read to its end, so the player can go on with its connection. Calling off a long
                        // one closes that: there's no other way to stop it)
                        val short = if (cl != null) cl in 0L..PROBE_SHORT else code == 206
                        if (ct.contains("text/html") || ct.contains("application/xhtml+xml")) {
                            if (!short) call.cancel()
                            return ProbeResult("a page", null, code, 0L, rawCt, "")
                        }
                        val body = resp.body
                        val head = if (body != null) {
                            val src = body.source()
                            // (what came before a connection failed still says what it is)
                            val ended = runCatching {
                                !src.request(512L) || short && run {
                                    // (the player waits for this answer: a server that doesn't end it soon isn't waited for.
                                    // OkHttp takes the limit off again with the answer's end, before anyone else's turn)
                                    src.timeout().deadline(PROBE_END_MS, TimeUnit.MILLISECONDS)
                                    !src.request(PROBE_SHORT + 1)
                                }
                            }.getOrDefault(false)
                            val peek = src.buffer.clone()
                            if (!ended) call.cancel()
                            String(peek.readByteArray(minOf(peek.size, 512L)), Charsets.UTF_8)
                        } else {
                            ""
                        }

                        val pathLower = current.encodedPath.lowercase(Locale.US)
                        val headTrim = head.trimStart('\uFEFF', ' ', '\t', '\r', '\n')
                        val isManifest = ct.contains("mpegurl") ||
                            ct.contains("dash+xml") ||
                            pathLower.endsWith(".m3u8") ||
                            pathLower.endsWith(".mpd") ||
                            headTrim.startsWith("#EXTM3U") ||
                            MPD_ROOT.containsMatchIn(headTrim)

                        val totalSize = when {
                            code == 206 -> CONTENT_RANGE_TOTAL.find(resp.header("Content-Range") ?: "")
                                ?.groupValues?.getOrNull(1)?.toLongOrNull()
                            code == 200 -> cl
                            else -> null
                        }

                        val reason = if (isManifest) {
                            ""
                        } else {
                            val trimmed = headTrim.lowercase(Locale.US)
                            if (trimmed.startsWith("<!doctype html") ||
                                trimmed.startsWith("<html") ||
                                trimmed.startsWith("<!doctype") ||
                                ct.startsWith("text/") ||
                                ct.startsWith("application/json") ||
                                ct.startsWith("application/xml")
                            ) {
                                "a page"
                            } else if (totalSize != null && totalSize in 0L until 1_048_576L) {
                                "a short clip"
                            } else {
                                ""
                            }
                        }
                        return ProbeResult(reason, if (reason.isEmpty()) finalUrl else null, code, totalSize ?: 0L, rawCt, head)
                    }
                }
                current = nextUrl!!
                hops++
            }
        } catch (e: Throwable) {
            return ProbeResult(probeFailure(e), null, 0)
        }
    }

    /** An answer to the link check up to this long is read to its end */
    private const val PROBE_SHORT = 1024L

    /** How long the link check waits for that end, once it has what it needs */
    private const val PROBE_END_MS = 150L

    /** No answer in time (counts as fine: the player gets its turn). */
    const val PROBE_TIMEOUT = "timeout"
    /** The host isn't there (no such name, refused, reset): the player would fail the same way. */
    const val PROBE_NO_ANSWER = "dead (no answer)"

    /** Why a probe failed with no HTTP answer: [PROBE_NO_ANSWER], [PROBE_TIMEOUT], or "" (unknown). */
    internal fun probeFailure(e: Throwable): String = when {
        e is java.io.InterruptedIOException -> PROBE_TIMEOUT // (SocketTimeoutException, OkHttp's call timeout)
        // (StreamDns refusing a local address is not the host being down)
        e is UnknownHostException -> if (e.message?.startsWith("Blocked ") == true) "" else PROBE_NO_ANSWER
        e is java.net.ConnectException || e is java.net.NoRouteToHostException || e is java.net.PortUnreachableException -> PROBE_NO_ANSWER
        e is java.net.SocketException && e.message?.contains("reset", ignoreCase = true) == true -> PROBE_NO_ANSWER
        else -> ""
    }
}
