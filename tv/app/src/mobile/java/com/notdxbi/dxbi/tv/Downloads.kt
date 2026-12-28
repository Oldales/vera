package com.notdxbi.dxbi.tv

import android.app.Activity
import android.app.Notification
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.StatFs
import android.widget.Toast
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.ResolvingDataSource
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.NoOpCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.offline.Download
import androidx.media3.exoplayer.offline.DefaultDownloadIndex
import androidx.media3.exoplayer.offline.DefaultDownloaderFactory
import androidx.media3.exoplayer.offline.DownloadManager
import androidx.media3.exoplayer.offline.DownloadNotificationHelper
import androidx.media3.exoplayer.offline.DownloadRequest
import androidx.media3.exoplayer.offline.DownloadService
import androidx.media3.exoplayer.scheduler.Requirements
import androidx.media3.exoplayer.scheduler.Scheduler
import com.notdxbi.dxbi.tv.phone.VeraPlayAnswer
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import kotlin.concurrent.thread
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.playback.VeraStreamHeaderInterceptor
import com.notdxbi.dxbi.tv.playback.VeraMediaGuard

internal const val MAX_DOWNLOAD_SUBTITLE_BYTES = 5L * 1024 * 1024

/** Blocks HTTPS -> HTTP scheme downgrades on any hop while still permitting HTTP -> HTTPS upgrades (e.g. LAN addon -> HTTPS CDN). */
internal class NoHttpsDowngradeInterceptor : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val initial = chain.call().request().url
        val current = chain.request().url
        if (VeraHttp.isSchemeDowngrade(initial, current)) {
            throw IOException("HTTPS to HTTP redirect refused")
        }
        val resp = chain.proceed(chain.request())
        if (resp.isRedirect) {
            val loc = resp.header("Location")?.let { current.resolve(it) }
            if (loc != null && VeraHttp.isSchemeDowngrade(current, loc)) {
                resp.close()
                throw IOException("HTTPS to HTTP redirect refused")
            }
        }
        return resp
    }
}

internal fun buildDownloadStreamClient(
    streamUrl: String,
    rawHeaders: Map<String, String>,
    baseClient: OkHttpClient,
    defaultUserAgent: String = "dxbi-tv",
): OkHttpClient {
    val sanitized = VeraStreamHeaderInterceptor.sanitizeHeaders(rawHeaders)
    val builder = baseClient.newBuilder()
        .followSslRedirects(true)
        .addNetworkInterceptor(NoHttpsDowngradeInterceptor())
    if (sanitized.isNotEmpty()) {
        builder.addNetworkInterceptor(
            VeraStreamHeaderInterceptor(
                streamOrigin = streamUrl.toHttpUrlOrNull(),
                rawHeaders = sanitized,
                defaultUserAgent = defaultUserAgent,
                subtitleUrls = emptySet(),
            ),
        )
    }
    return builder.build()
}

/**
 * Streams a downloaded subtitle response to [file] up to [maxBytes]. Rejects oversized responses
 * (either declared via Content-Length or observed while streaming), cancels [call] if supplied,
 * and deletes any partial file left on disk.
 */
internal fun saveSubtitleBounded(
    response: okhttp3.Response,
    file: File,
    maxBytes: Long = MAX_DOWNLOAD_SUBTITLE_BYTES,
    call: okhttp3.Call? = null,
): Boolean {
    if (!response.isSuccessful) return false
    val body = response.body ?: return false
    val declared = body.contentLength().takeIf { it >= 0L }
        ?: response.header("Content-Length")?.trim()?.toLongOrNull()
    if (declared != null && declared > maxBytes) {
        call?.cancel()
        runCatching { file.delete() }
        return false
    }
    var exceeded = false
    val ok = try {
        file.outputStream().use { out ->
            val input = body.byteStream()
            val buf = ByteArray(8192)
            var total = 0L
            while (true) {
                val n = input.read(buf)
                if (n == -1) break
                total += n
                if (total > maxBytes) {
                    exceeded = true
                    call?.cancel()
                    break
                }
                out.write(buf, 0, n)
            }
        }
        !exceeded
    } catch (_: Throwable) {
        false
    }
    if (!ok) runCatching { file.delete() }
    return ok
}

/**
 * Phones: films and episodes saved to watch offline. A stream (an addon's
 * link, debrid ones included) is downloaded in the background with Media3's DownloadManager, its
 * subtitles alongside, and plays from the phone in dx.bi's player, picking up where it was left.
 * dx.bi picks the stream (in the quality asked for: plugin api.phone.download), or it's the one
 * chosen from the list.
 *
 * Torrents download through dx.bi's own torrent engine (TorrentEngine), which the downloader reads
 * from like any other link (dxbi-torrent://<hash>…, resolved to its local address each time).
 */
@OptIn(UnstableApi::class)
object Downloads {

    class Item(val id: String, val stream: JSONObject, val state: Int, val percent: Float, val bytes: Long, val total: Long, val stopped: Boolean, val watchedAt: Long) {
        val title: String get() = stream.optString("title")
        val subtitle: String get() = stream.optString("subtitle")
        val art: String? get() = stream.optString("background").takeIf { it.startsWith("http") }
        val poster: String? get() = stream.optString("poster").takeIf { it.startsWith("http") }
        val metaId: String get() = stream.optString("metaId")
        val videoId: String get() = stream.optString("videoId")
        val type: String get() = stream.optString("type")
        val season: Int? get() = if (stream.has("season") && !stream.isNull("season")) stream.optInt("season") else null
        val number: Int? get() = if (stream.has("number") && !stream.isNull("number")) stream.optInt("number") else null
        val quality: String get() = stream.optString("quality")
        val provider: String get() = stream.optString("provider")
        val done get() = state == Download.STATE_COMPLETED
        val failed get() = state == Download.STATE_FAILED
        val paused get() = stopped && !done && !failed
        val watched get() = watchedAt > 0
    }

    /** Downloads → Settings: what the Download buttons save, deleting watched ones, Wi-Fi only, where */
    data class Settings(val quality: String, val autoDelete: String, val wifiOnly: Boolean, val storage: Int)

    /** Somewhere downloads can go: the phone itself, or a memory card */
    data class Place(val index: Int, val label: String, val dir: File, val free: Long)

    private val _items = MutableStateFlow<List<Item>>(emptyList())
    val items: StateFlow<List<Item>> = _items

    private val _settings = MutableStateFlow(Settings("ask", "off", false, 0))
    val settings: StateFlow<Settings> = _settings

    /**
     * Vera: Downloads → Settings chose a memory card that isn't in the phone now. The downloads' store opens on
     * the phone's storage meanwhile (it can't wait), so nothing new is saved (the downloads stay paused, or they'd
     * land on the phone and be lost once the card is back) and the Downloads screen says why. Choosing the
     * phone's storage in Settings ends it.
     */
    private val _storageMissing = MutableStateFlow(false)
    val storageMissing: StateFlow<Boolean> = _storageMissing

    /** Waiting for Wi-Fi (or any connection) before the downloads can carry on */
    private val _waiting = MutableStateFlow(false)
    val waiting: StateFlow<Boolean> = _waiting

    @Volatile private var manager: DownloadManager? = null
    // (for removals the list starts itself: watched ones)
    @Volatile private var appContext: Context? = null
    private val storageLock = Any()
    @Volatile private var dbProvider: StandaloneDatabaseProvider? = null
    @Volatile private var cacheRef: SimpleCache? = null
    @Volatile private var prefsRef: android.content.SharedPreferences? = null
    private val handler = Handler(Looper.getMainLooper())
    private val refreshExecutor = Executors.newSingleThreadExecutor { task -> Thread(task, "dxbi-downloads-refresh").apply { isDaemon = true } }
    private val refreshSeq = AtomicLong(0L)
    private val headerCache = ConcurrentHashMap<String, Map<String, String>>()
    private val http by lazy {
        VeraHttp.newBuilder()
            .followSslRedirects(true)
            .addNetworkInterceptor(NoHttpsDowngradeInterceptor())
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .build()
    }

    private fun savedHeadersFor(url: String): Map<String, String>? {
        val normalized = url.toHttpUrlOrNull()?.toString()
        headerCache[url]?.let { return it }
        if (normalized != null && normalized != url) headerCache[normalized]?.let { return it }
        val app = appContext ?: return null
        val prefs = prefsOf(app)
        val raw = prefs.getString("headers:$url", null)
            ?: normalized?.takeIf { it != url }?.let { prefs.getString("headers:$it", null) }
            ?: return null
        val obj = runCatching { JSONObject(raw) }.getOrNull() ?: return null
        if (obj.length() == 0) return null
        val saved = VeraStreamHeaderInterceptor.sanitizeHeaders(obj.keys().asSequence().associateWith { obj.optString(it) })
        if (saved.isEmpty()) return null
        if (headerCache.size >= 128) headerCache.clear()
        headerCache[url] = saved
        if (normalized != null) headerCache[normalized] = saved
        return saved
    }

    private fun defaultUserAgent(): String =
        appContext?.let { runCatching { "dxbi-tv/${BuildConfigVersion.name(it)}" }.getOrNull() } ?: "dxbi-tv"

    private fun streamCallFactory(stream: JSONObject): okhttp3.Call.Factory {
        val guarded = http.newBuilder().addNetworkInterceptor(VeraMediaGuard(stream)).build()
        return okhttp3.Call.Factory { request ->
            val streamUrl = request.url.toString()
            val saved = savedHeadersFor(streamUrl)
            val client = if (saved.isNullOrEmpty()) {
                guarded
            } else {
                buildDownloadStreamClient(streamUrl, saved, guarded, defaultUserAgent())
            }
            client.newCall(request)
        }
    }

    @Synchronized
    private fun prefsOf(context: Context): android.content.SharedPreferences {
        prefsRef?.let { return it }
        val p = context.applicationContext.getSharedPreferences("downloads", Context.MODE_PRIVATE)
        _settings.value = Settings(
            p.getString("quality", "ask") ?: "ask",
            p.getString("autoDelete", "off") ?: "off",
            p.getBoolean("wifiOnly", false),
            p.getInt("storage", 0),
        )
        prefsRef = p
        return p
    }

    private fun prepareStorage(app: Context) {
        if (cacheRef != null && dbProvider != null) return
        synchronized(storageLock) {
            if (cacheRef != null && dbProvider != null) return
            appContext = app
            prefsOf(app)
            val db = StandaloneDatabaseProvider(app)
            cleanMoves(app)
            val c = SimpleCache(folder(app), NoOpCacheEvictor(), db)
            dbProvider = db
            cacheRef = c
            if (_storageMissing.value) toast(app, "Your memory card isn't in this phone: the downloads saved on it can't play, and new ones wait, until it's back.", long = true)
        }
    }

    fun warm(context: Context) {
        val app = context.applicationContext
        prepareStorage(app)
        if (manager == null) handler.post { runCatching { manager(app) } }
    }

    /** The phone's own storage, then any memory card (the app's own folder on each) */
    fun places(context: Context): List<Place> {
        val app = context.applicationContext
        val dirs = app.getExternalFilesDirs(null).toList()
        val out = mutableListOf<Place>()
        dirs.forEachIndexed { i, d ->
            if (d == null) return@forEachIndexed
            // (a memory card taken out or not ready yet isn't a place to save to)
            if (i > 0 && runCatching { android.os.Environment.getExternalStorageState(d) }.getOrNull() != android.os.Environment.MEDIA_MOUNTED) return@forEachIndexed
            val free = runCatching { StatFs(d.path).availableBytes }.getOrDefault(-1L)
            out += Place(i, if (i == 0) "Phone storage" else if (dirs.size > 2) "Memory card $i" else "Memory card", File(d, "downloads"), free)
        }
        if (out.isEmpty()) out += Place(0, "Phone storage", File(app.filesDir, "downloads"), runCatching { StatFs(app.filesDir.path).availableBytes }.getOrDefault(-1L))
        return out
    }

    private fun folder(context: Context): File {
        val all = places(context)
        val wanted = prefsOf(context).getInt("storage", 0)
        val place = all.firstOrNull { it.index == wanted }
        _storageMissing.value = place == null && wanted != 0
        return (place ?: all.first()).dir
    }

    fun manager(context: Context): DownloadManager {
        manager?.let { return it }
        val app = context.applicationContext
        prepareStorage(app)
        if (Looper.myLooper() != Looper.getMainLooper()) {
            val latch = CountDownLatch(1)
            handler.post {
                try { manager(app) } finally { latch.countDown() }
            }
            latch.await()
            return manager!!
        }
        manager?.let { return it }
        // The same URL can serve different titles. Carry the request's policy through redirects, retries,
        // segment loads and restarts without a global permission keyed by URL.
        val executor = Executors.newFixedThreadPool(2)
        val cache = cacheRef!!
        val m = DownloadManager(app, DefaultDownloadIndex(dbProvider!!)) { request ->
            val stream = runCatching { JSONObject(request.data.decodeToString()) }.getOrNull() ?: JSONObject()
            val source = CacheDataSource.Factory().setCache(cache).setUpstreamDataSourceFactory(withHeaders(stream))
            DefaultDownloaderFactory(source, executor).createDownloader(request)
        }
        m.maxParallelDownloads = 2
        m.requirements = requirements()
        // (the chosen memory card isn't there: nothing is saved to the phone's storage in its place)
        if (_storageMissing.value) m.pauseDownloads()
        m.addListener(object : DownloadManager.Listener {
            override fun onDownloadChanged(manager: DownloadManager, download: Download, finalException: Exception?) {
                // a torrent's own copy goes once the download has it all
                // (a season pack's other episodes still being saved keep the torrent's folder)
                if (download.state == Download.STATE_COMPLETED) download.request.uri.toString().let { url ->
                    TorrentEngine.hashOf(url)?.let { TorrentEngine.drop(app, url, torrentDir(app), torrentInUse(it, download.request.id, manager.currentDownloads)) }
                }
                // (its link may have run out: the next pick asks for streams afresh)
                if (download.state == Download.STATE_FAILED) com.notdxbi.dxbi.tv.phone.net.VeraStreamsAhead.clear()
                refresh()
            }
            override fun onDownloadRemoved(manager: DownloadManager, download: Download) = refresh()
            override fun onInitialized(manager: DownloadManager) {
                refreshExecutor.execute {
                    // (torrents left behind by downloads that have since gone)
                    val wanted = runCatching {
                        manager.downloadIndex.getDownloads().use { c ->
                            buildSet { while (c.moveToNext()) if (c.download.state != Download.STATE_COMPLETED) TorrentEngine.hashOf(c.download.request.uri.toString())?.let { add(it) } }
                        }
                    }.getOrNull()
                    if (wanted != null) TorrentEngine.tidy(torrentDir(app), wanted)
                    // Downloads only run while the service does, and nothing else brings it back after
                    // dx.bi was updated, closed by Android or the phone restarted: they sat at
                    // "Downloading 0%" for ever
                    val unfinished = runCatching {
                        manager.downloadIndex.getDownloads(Download.STATE_QUEUED, Download.STATE_DOWNLOADING, Download.STATE_RESTARTING).use { it.count > 0 }
                    }.getOrDefault(false)
                    if (unfinished && !_storageMissing.value) runCatching { DownloadService.sendResumeDownloads(app, DownloadsService::class.java, false) }
                }
                refresh()
            }
            override fun onRequirementsStateChanged(manager: DownloadManager, requirements: Requirements, notMetRequirements: Int) = refresh()
        })
        manager = m
        refresh()
        return m
    }

    private fun requirements() = Requirements(if (_settings.value.wifiOnly) Requirements.NETWORK_UNMETERED else Requirements.NETWORK)

    /**
     * Where torrents being downloaded keep their own copy until it's been saved: the app's own
     * storage, never shared storage (Android/data, a memory card), which Android serves through
     * FUSE. There, libtorrent's file handling crashed Android 14's storage daemon, which took
     * dx.bi (and every app using storage) down with it a few seconds into a download.
     */
    private fun torrentDir(context: Context): File = File(context.noBackupFilesDir, "torrent-parts")

    /** Addons can ask for headers on their links: kept per link and scoped per download via [VeraStreamHeaderInterceptor] */
    private fun withHeaders(stream: JSONObject): DataSource.Factory = ResolvingDataSource.Factory(
        OkHttpDataSource.Factory(streamCallFactory(stream)).setUserAgent(defaultUserAgent()),
    ) { spec ->
        val app = appContext
        if (spec.uri.scheme == TorrentEngine.SCHEME) {
            spec.withUri(TorrentEngine.resolveDownload(app ?: throw java.io.IOException("Downloads aren't set up"), spec.uri, torrentDir(app)))
        } else {
            spec
        }
    }

    /**
     * What the player reads a download through: the phone first, the internet for anything not saved yet.
     * Its subtitles were saved as files (file://), which only DefaultDataSource opens: through the
     * cache alone (web addresses only) they failed, and downloads had no subtitles to choose.
     */
    fun playback(context: Context, stream: JSONObject): DataSource.Factory {
        manager(context)
        val saved = CacheDataSource.Factory().setCache(cacheRef!!).setUpstreamDataSourceFactory(withHeaders(stream)).setCacheWriteDataSinkFactory(null)
        return DefaultDataSource.Factory(context.applicationContext, saved)
    }

    /**
     * Whether a download other than [exceptId], not finished yet, saves from the torrent [hash] (a season
     * pack's other episodes): its folder must stay. [current]: the manager's running and queued ones (read
     * on the main thread), as the list shown may not have them yet.
     */
    private fun torrentInUse(hash: String, exceptId: String, current: List<Download> = emptyList()): Boolean =
        current.any { it.request.id != exceptId && TorrentEngine.hashOf(it.request.uri.toString()) == hash } ||
            _items.value.any { it.id != exceptId && !it.done && TorrentEngine.hashOf(it.stream.optString("url")) == hash }

    /** The download of one film or episode, if there is one */
    fun find(metaId: String, videoId: String): Item? = _items.value.firstOrNull { it.metaId == metaId && it.videoId == videoId }

    /**
     * Starts saving the stream the page (or the plugin's pick) handed over (the same details the
     * player gets). [quiet]: no "Downloading…" message (a whole season says it once). False when it
     * can't be downloaded or already is.
     */
    /**
     * A message on screen from any thread. [add] is called from the page's bridge and from
     * background coroutines (a torrent picked to download), and a Toast made off the main thread
     * crashed the app ("Can't toast on a thread that has not called Looper.prepare()").
     */
    fun toast(context: Context, text: String, long: Boolean = false) {
        val app = context.applicationContext
        val show = { Toast.makeText(app, text, if (long) Toast.LENGTH_LONG else Toast.LENGTH_SHORT).show() }
        if (android.os.Looper.myLooper() == android.os.Looper.getMainLooper()) show() else android.os.Handler(android.os.Looper.getMainLooper()).post(show)
    }

    fun add(context: Context, json: String, quiet: Boolean = false): Boolean {
        val app = context.applicationContext
        manager(app)
        val stream = JSONObject(json)
        if (!VeraMediaGuard(stream).permits(stream)) {
            if (!quiet) toast(app, VeraPlayAnswer.DENIED_MESSAGE, long = true)
            return false
        }
        // a torrent: { infoHash, fileIdx, trackers[], name } (plugin api.phone.download / downloadOption)
        stream.optJSONObject("magnet")?.takeIf { it.optString("infoHash").matches(Regex("(?i)[0-9a-f]{40}")) }?.let { m ->
            val trackers = m.optJSONArray("trackers")?.let { a -> (0 until a.length()).map { a.optString(it) }.filter { it.isNotEmpty() } } ?: emptyList()
            stream.put("url", TorrentEngine.downloadUri(m.optString("infoHash"), m.optInt("fileIdx", -1), trackers, m.optString("name")))
            stream.remove("magnet")
            stream.put("torrent", false)
        }
        val url = stream.optString("url")
        if (url.isEmpty() || stream.optBoolean("torrent")) {
            // (a torrent the page started playing: its address only lasts while it plays)
            toast(app, "Couldn't download that one. Try Download again from the stream's ⋮ menu.", long = true)
            return false
        }
        // (a stream played through the page names its title in its player address:
        // #/player/<stream>/<addon>/<meta addon>/<type>/<id>/<video>)
        val parts = stream.optString("hash").split("/")
        if (stream.optString("metaId").isEmpty() && parts.size >= 8 && parts[1] == "player") {
            stream.put("type", Uri.decode(parts[5])).put("metaId", Uri.decode(parts[6]))
            if (stream.optString("videoId").isEmpty()) stream.put("videoId", Uri.decode(parts[7]))
        }
        val metaId = stream.optString("metaId")
        val videoId = stream.optString("videoId").ifEmpty { metaId }
        stream.put("videoId", videoId)
        val id = (if (metaId.isNotEmpty()) "$metaId:$videoId" else "${stream.optString("hash").hashCode()}-$videoId").replace(Regex("[^\\w:.-]"), "_")
        val old = _items.value.firstOrNull { it.id == id }
        if (old != null && !old.failed) {
            if (!quiet) toast(app, if (old.done) "Already downloaded" else "Already downloading")
            return false
        }
        if (!quiet) toast(app, "Downloading ${listOf(stream.optString("title"), stream.optString("subtitle")).filter { it.isNotEmpty() }.joinToString(" · ")}")
        val p = prefsOf(app)
        p.edit().remove("watched:$id").remove("pos:$id").apply()
        thread(name = "dxbi-download-prepare") {
            val normalizedUrl = url.toHttpUrlOrNull()?.toString()
            headerCache.remove(url)
            if (normalizedUrl != null) headerCache.remove(normalizedUrl)
            val headers = stream.optJSONObject("headers")?.takeIf { it.length() > 0 }
            if (headers != null) {
                val sanitized = VeraStreamHeaderInterceptor.sanitizeHeaders(headers.keys().asSequence().associateWith { headers.optString(it) })
                if (sanitized.isNotEmpty()) {
                    val cleanJson = JSONObject(sanitized).toString()
                    p.edit().putString("headers:$url", cleanJson).apply {
                        if (normalizedUrl != null && normalizedUrl != url) putString("headers:$normalizedUrl", cleanJson)
                    }.apply()
                    if (headerCache.size >= 128) headerCache.clear()
                    headerCache[url] = sanitized
                    if (normalizedUrl != null) headerCache[normalizedUrl] = sanitized
                } else {
                    p.edit().remove("headers:$url").apply {
                        if (normalizedUrl != null) remove("headers:$normalizedUrl")
                    }.apply()
                }
            } else {
                p.edit().remove("headers:$url").apply {
                    if (normalizedUrl != null) remove("headers:$normalizedUrl")
                }.apply()
            }
            // (a torrent's copy from a failed try is picked up again: only a different one is dropped)
            if (old != null) old.stream.optString("url").takeIf { it != url }?.let { was ->
                TorrentEngine.hashOf(was)?.let { h -> TorrentEngine.drop(app, was, torrentDir(app), h == TorrentEngine.hashOf(url) || torrentInUse(h, id)) }
            }
            // subtitles are small: saved straight away (up to three, already ordered by language, capped at 5 MB each)
            val subs = stream.optJSONArray("subtitles") ?: JSONArray()
            val saved = JSONArray()
            val dir = File(app.filesDir, "download-subs/$id").apply { mkdirs() }
            for (i in 0 until minOf(subs.length(), 3)) {
                val s = subs.optJSONObject(i) ?: continue
                val subUrl = s.optString("url")
                val file = File(dir, "$i." + (Uri.parse(subUrl).lastPathSegment?.substringAfterLast('.', "srt")?.take(4)?.takeIf { it.matches(Regex("srt|vtt|ass|ssa")) } ?: "srt"))
                val ok = runCatching {
                    VeraHttp.publicGet(subUrl, maxRedirects = 5, allowSameOriginPrivate = url.toHttpUrlOrNull()) { call, r ->
                        saveSubtitleBounded(r, file, MAX_DOWNLOAD_SUBTITLE_BYTES, call)
                    }
                }.getOrElse {
                    runCatching { file.delete() }
                    false
                }
                // (addons' links often have no extension: the file's first line says what it is)
                val named = if (!ok) file else runCatching {
                    val head = file.inputStream().use { input -> ByteArray(512).let { b -> String(b, 0, maxOf(0, input.read(b)), Charsets.UTF_8) } }.trimStart('\uFEFF', ' ', '\r', '\n')
                    val ext = when {
                        head.startsWith("WEBVTT") -> "vtt"
                        head.startsWith("[Script Info]", ignoreCase = true) -> "ass"
                        else -> file.extension
                    }
                    if (ext == file.extension) file else File(dir, "$i.$ext").also { file.renameTo(it) }
                }.getOrDefault(file)
                if (ok) saved.put(JSONObject(s.toString()).put("url", Uri.fromFile(named).toString()))
            }
            stream.put("subtitles", saved)
            if (old != null) DownloadService.sendRemoveDownload(app, DownloadsService::class.java, id, false)
            val request = DownloadRequest.Builder(id, Uri.parse(url)).setData(stream.toString().toByteArray()).build()
            DownloadService.sendAddDownload(app, DownloadsService::class.java, request, false)
        }
        return true
    }

    fun remove(context: Context, item: Item) {
        DownloadService.sendRemoveDownload(context.applicationContext, DownloadsService::class.java, item.id, false)
        val rawUrl = item.stream.optString("url")
        if (rawUrl.isNotEmpty()) headerCache.remove(rawUrl)
        TorrentEngine.hashOf(rawUrl)?.let { h ->
            TorrentEngine.drop(context.applicationContext, rawUrl, torrentDir(context.applicationContext), torrentInUse(h, item.id, manager?.currentDownloads.orEmpty()))
        }
        File(context.applicationContext.filesDir, "download-subs/${item.id}").deleteRecursively()
        prefsOf(context).edit().remove("pos:${item.id}").remove("watched:${item.id}").remove("veraAdult:${item.id}").apply {
            if (rawUrl.isNotEmpty()) remove("headers:$rawUrl")
        }.apply()
    }

    fun pause(context: Context, item: Item) =
        DownloadService.sendSetStopReason(context.applicationContext, DownloadsService::class.java, item.id, 1, false)

    fun resume(context: Context, item: Item) =
        DownloadService.sendSetStopReason(context.applicationContext, DownloadsService::class.java, item.id, Download.STOP_REASON_NONE, false)

    /**
     * A failed one, again (the same link: Torrentio's ask the debrid service afresh each time). Added again over
     * itself, not removed first: removing deleted what it had saved, and it started again from 0%. Media3 queues a
     * failed download added again with its saved parts kept, and carries on from them.
     */
    fun retry(context: Context, item: Item) {
        val request = DownloadRequest.Builder(item.id, Uri.parse(item.stream.optString("url"))).setData(item.stream.toString().toByteArray()).build()
        DownloadService.sendAddDownload(context.applicationContext, DownloadsService::class.java, request, false)
    }

    /**
     * P0-A: the class phone.veraSavedLink found online for [item]'s title ([found]; null when it found none). A legacy
     * download takes a found clean or adult class, and a stored clean download becomes adult when found adult online
     * (AdultSafetySpec reclassify: adult never becomes clean, and a failed or unknown lookup changes nothing). Kept
     * beside the download (its request can't be changed without starting it again). Returns the class it has now.
     */
    fun reclassify(context: Context, item: Item, found: VeraPlayAnswer.Stored?): VeraPlayAnswer.Stored {
        val stored = VeraPlayAnswer.storedOf(item.stream)
        val next = VeraPlayAnswer.reclassify(stored, found)
        val name = VeraPlayAnswer.storedName(next)
        if (next != stored && name != null) {
            prefsOf(context).edit().putString("veraAdult:${item.id}", name).apply()
            refresh()
        }
        return next
    }

    fun setWatched(context: Context, item: Item, watched: Boolean) {
        prefsOf(context).edit().apply { if (watched) putLong("watched:${item.id}", System.currentTimeMillis()) else remove("watched:${item.id}") }.apply()
        refresh()
    }

    /** Deletes every download that's been watched */
    fun removeWatched(context: Context, visible: List<Item>) = visible.filter { it.watched && it.done }.forEach { remove(context, it) }

    /** Plays a download in dx.bi's player, from the phone, where it was left */
    /** [subtitleStart]: how subtitles start now (Stremio.veraSubtitleStart); null keeps what it was saved with */
    fun play(context: Context, item: Item, fromStart: Boolean = false, startingToken: Int = 0, subtitleStart: JSONObject? = null) {
        val stream = withSubtitleStart(item.stream, subtitleStart)
            .put("offline", item.id)
            .put("startMs", if (fromStart) 0L else prefsOf(context).getLong("pos:${item.id}", item.stream.optLong("startMs", 0L)))
            // (no up-next card or skip times offline: those come from the internet)
            .put("next", JSONObject.NULL)
        // The original web playback may still have delayed commands in flight.
        stream.remove("playbackId")
        // (one video at a time. This one starts where it was left on the phone, wherever the TV is)
        Cast.makeRoomForDownload()
        if (!PlayerActivity.start(context, stream.toString(), seamless = true, startingToken = startingToken)) {
            Phone.clearStartingNext(startingToken)
            toast(context, "Couldn't open the Android player.", long = true)
        }
    }

    /** Where a download was left (the player says when it closes): near the end counts as watched */
    fun leftAt(id: String, positionMs: Long, durationMs: Long, ended: Boolean, closing: Boolean = true) {
        val p = prefsRef ?: return
        // (Vera, REV 140: 90%, the page's and Stremio's line, so a download's Delete watched agrees with the episode's mark;
        // decided only as the player closes: a 5 s tick past 90% and a rewind after it isn't watched)
        val finished = closing && (ended || (durationMs > 60_000 && positionMs >= durationMs * 0.9))
        p.edit().putLong("pos:$id", if (finished) 0L else positionMs).apply {
            if (finished && !p.contains("watched:$id")) putLong("watched:$id", System.currentTimeMillis())
        }.apply()
        refresh()
    }

    // ---------------------------------------------------------------------------------------------
    // Settings

    fun setQuality(context: Context, quality: String) {
        prefsOf(context).edit().putString("quality", quality).apply()
        _settings.value = _settings.value.copy(quality = quality)
    }

    fun setAutoDelete(context: Context, mode: String) {
        prefsOf(context).edit().putString("autoDelete", mode).apply()
        _settings.value = _settings.value.copy(autoDelete = mode)
        refresh()
    }

    fun setWifiOnly(context: Context, on: Boolean) {
        prefsOf(context).edit().putBoolean("wifiOnly", on).apply()
        _settings.value = _settings.value.copy(wifiOnly = on)
        manager?.requirements = requirements()
    }

    // (one move at a time, and never while a last one's leftovers are being cleared)
    private val moveLock = Any()

    /** Whether [place] already holds downloads of its own, which a move there would never touch. Reads the storage. */
    fun holdsOthers(context: Context, place: Place): Boolean = folder(context).let { it != place.dir && DownloadMove.holdsOthers(it, place.dir) }

    /** Downloads are kept in [place] from now on, then Vera restarts; the ones where they were kept until now stay there. False: it couldn't */
    fun switchTo(activity: Activity, place: Place): Boolean {
        if (!choose(activity.applicationContext, place)) return false
        restart(activity)
        return true
    }

    private fun choose(app: Context, place: Place): Boolean = prefsOf(app).edit().putInt("storage", place.index).commit()

    /** Starts Vera again as a new process: the downloads' store can't be reopened somewhere else while it runs */
    private fun restart(activity: Activity) {
        val start = activity.packageManager.getLaunchIntentForPackage(activity.packageName)?.component
        if (start != null) activity.startActivity(Intent.makeRestartActivityTask(start))
        Runtime.getRuntime().exit(0)
    }

    /**
     * Moves downloads to another place (the phone or a memory card), then restarts Vera. [progress] hears how far
     * the copy is (0 to 1), on another thread. Nothing that was there before is lost, nor anything here until the
     * copy is whole (DownloadMove); with other downloads there, it's [switchTo]'s to do.
     */
    fun moveTo(activity: Activity, place: Place, progress: (Float) -> Unit, failed: (String) -> Unit) {
        val app = activity.applicationContext
        val from = folder(app)
        if (from == place.dir) {
            // (the chosen memory card is missing and the store is already on this place: only the choice changes,
            // and Vera restarts as after a move; what's on the card stays there)
            if (_storageMissing.value && prefsOf(app).getInt("storage", 0) != place.index) switchTo(activity, place)
            return
        }
        manager?.pauseDownloads()
        thread(name = "dxbi-download-move") {
            try {
                Thread.sleep(800) // (the running ones let go of their files)
                synchronized(moveLock) {
                    // (as much room as there is now, not when Settings opened)
                    val free = places(app).firstOrNull { it.index == place.index }?.free ?: throw DownloadMove.Problem("That storage isn't there any more.")
                    DownloadMove.copy(from, place.dir, free, progress) { choose(app, place) }
                    DownloadMove.discard(from)
                }
                handler.post { restart(activity) }
            } catch (e: Exception) {
                android.util.Log.w("Vera", "downloads not moved", e)
                handler.post {
                    if (!_storageMissing.value) manager?.resumeDownloads()
                    failed((e as? DownloadMove.Problem)?.message ?: "Couldn't move your downloads. They're still where they were.")
                }
            }
        }
    }

    /** What a move left behind when Vera was closed during it, off the main thread (it can be many gigabytes) */
    private fun cleanMoves(app: Context) {
        thread(name = "dxbi-download-clean", isDaemon = true) {
            synchronized(moveLock) { places(app).forEach { p -> runCatching { DownloadMove.clean(p.dir) } } }
        }
    }

    // ---------------------------------------------------------------------------------------------

    private val tick = Runnable { refresh() }

    fun refresh() {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            handler.post(tick)
            return
        }
        val m = manager ?: return
        val seq = refreshSeq.incrementAndGet()
        val liveList = m.currentDownloads.toList()
        val notMet = m.notMetRequirements
        val autoDelete = _settings.value.autoDelete
        val app = appContext ?: return
        val p = prefsOf(app)
        handler.removeCallbacks(tick)
        if (liveList.isNotEmpty()) handler.postDelayed(tick, 1000)
        refreshExecutor.execute {
            val list = mutableListOf<Item>()
            val now = System.currentTimeMillis()
            runCatching {
                m.downloadIndex.getDownloads().use { c ->
                    while (c.moveToNext()) {
                        val d = c.download
                        // (P0-A: apply any class found for the download's title online since it was saved)
                        val stream = VeraPlayAnswer.withReclassified(
                            runCatching { JSONObject(String(d.request.data)) }.getOrDefault(JSONObject()),
                            p.getString("veraAdult:${d.request.id}", null),
                        )
                        list += Item(d.request.id, stream, d.state, d.percentDownloaded.coerceAtLeast(0f), d.bytesDownloaded, d.contentLength, d.stopReason != Download.STOP_REASON_NONE, p.getLong("watched:${d.request.id}", 0L))
                    }
                }
            }
            if (refreshSeq.get() != seq) return@execute
            // (the index only keeps how far a download got now and then: the ones running are read live)
            val live = liveList.associateBy { it.request.id }
            val items = list.map { i -> live[i.id]?.let { d -> Item(i.id, i.stream, d.state, d.percentDownloaded.coerceAtLeast(0f), d.bytesDownloaded, d.contentLength, d.stopReason != Download.STOP_REASON_NONE, i.watchedAt) } ?: i }
                .sortedWith(compareBy({ it.stream.optString("title") }, { it.season ?: 0 }, { it.number ?: 0 }))
            // watched ones go the way Downloads → Settings says
            val wait = when (autoDelete) { "finished" -> 0L; "day" -> 24 * 3600 * 1000L; else -> -1L }
            val gone = if (wait < 0) emptyList() else items.filter { it.done && it.watched && now - it.watchedAt >= wait }
            _items.value = items - gone.toSet()
            _waiting.value = notMet != 0 && items.any { !it.done && !it.failed && !it.paused }
            // torrents fetch only while their download runs (not paused, or waiting for Wi-Fi)
            TorrentEngine.keepRunning(liveList.filter { it.state == Download.STATE_DOWNLOADING }.mapNotNull { TorrentEngine.hashOf(it.request.uri.toString()) }.toSet())
            if (gone.isNotEmpty()) handler.post { gone.forEach { remove(app, it) } }
        }
    }

}

/** Keeps downloads going with the app closed, with their progress in a notification */
@OptIn(UnstableApi::class)
class DownloadsService : DownloadService(
    FOREGROUND_NOTIFICATION_ID,
    DEFAULT_FOREGROUND_NOTIFICATION_UPDATE_INTERVAL,
    CHANNEL,
    R.string.downloads_channel,
    0,
) {
    override fun getDownloadManager(): DownloadManager = Downloads.manager(this)

    override fun getScheduler(): Scheduler? = null

    override fun getForegroundNotification(downloads: MutableList<Download>, notMetRequirements: Int): Notification =
        DownloadNotificationHelper(this, CHANNEL).buildProgressNotification(this, R.drawable.ic_play, null, null, downloads, notMetRequirements)

    private companion object {
        const val FOREGROUND_NOTIFICATION_ID = 7041
        const val CHANNEL = "downloads"
    }
}

/** A copy of a download's [stream] with "Subtitles when a video starts" as [now] says it (the page's
 *  phone.veraSubtitleStart: the hand-off's own fields, and "start", the subtitle file that starts or -1) */
internal fun withSubtitleStart(stream: JSONObject, now: JSONObject?): JSONObject {
    val out = JSONObject(stream.toString())
    if (now == null) return out
    for (key in now.keys()) if (key != "start") out.put(key, now.get(key))
    val start = now.optInt("start", -1)
    out.optJSONArray("subtitles")?.let { list -> for (i in 0 until list.length()) list.optJSONObject(i)?.put("start", i == start) }
    return out
}
