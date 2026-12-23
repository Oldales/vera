package com.notdxbi.dxbi.tv

import android.content.Context
import android.net.Uri
import android.util.Log
import fi.iki.elonen.NanoHTTPD
import org.libtorrent4j.AlertListener
import org.libtorrent4j.AnnounceEntry
import org.libtorrent4j.Priority
import org.libtorrent4j.SessionHandle
import org.libtorrent4j.SessionManager
import org.libtorrent4j.SessionParams
import org.libtorrent4j.SettingsPack
import org.libtorrent4j.Sha1Hash
import org.libtorrent4j.TorrentFlags
import org.libtorrent4j.TorrentHandle
import org.libtorrent4j.TorrentInfo
import org.libtorrent4j.alerts.Alert
import org.libtorrent4j.alerts.AlertType
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.RandomAccessFile
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Locale
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/**
 * Torrents played on the TV itself, with no streaming server anywhere: libtorrent fetches the file
 * in order (the part being watched first), and a small web server on 127.0.0.1 hands it to the
 * player as if it were any other link, waiting for pieces that haven't arrived yet.
 *
 * One torrent at a time; its download is deleted when playback stops (and at the next start, in
 * case the app was closed mid-way).
 *
 * Phones also save torrents to watch offline (Downloads.kt): those are "kept" torrents, any number
 * at once, in a folder that survives restarts. Media3's downloader copies the file from the same
 * web server (/k/<hash>/<file>) as it arrives, and the torrent's own copy is deleted once that's done.
 * libtorrent has one handle per torrent: the episodes of a season pack (each its own download, and the
 * one playing) share it, each reading its own file, and its folder goes once none of them needs it.
 */
object TorrentEngine {
    private const val TAG = "dxbi-torrent"
    private const val METADATA_TIMEOUT_S = 60
    private const val READ_AHEAD_PIECES = 12
    private const val PIECE_WAIT_MS = 90_000L
    // (a download's reader gives up a little sooner than its HTTP client would, then asks again from
    // where it got to: Media3 retries, and only fails after several waits with nothing new)
    private const val KEPT_PIECE_WAIT_MS = 45_000L
    internal const val MAX_METADATA_BYTES = 10 * 1024 * 1024
    internal const val MAX_HTTP_CONNECTIONS = 16
    internal val HASH_RE = Regex("^[0-9a-fA-F]{40}$")
    const val SCHEME = "dxbi-torrent"

    /** Per-process random auth token required in all local NanoHTTPD `/t/` and `/k/` URLs. */
    private val urlToken: String = ByteArray(16).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }

    internal fun isValidInfoHash(hash: String?): Boolean = hash != null && HASH_RE.matches(hash)

    internal fun isMetadataSizeAllowed(bytes: ByteArray?): Boolean =
        bytes != null && bytes.isNotEmpty() && bytes.size <= MAX_METADATA_BYTES

    internal fun isPathWithinRoot(candidate: File, root: File): Boolean {
        // (File.toPath isn't on Android 7: compared folder by folder with Kotlin's own startsWith)
        val canonicalRoot = root.canonicalFile
        val canonicalCandidate = candidate.canonicalFile
        return canonicalCandidate.startsWith(canonicalRoot) && canonicalCandidate != canonicalRoot
    }

    internal fun safeTorrentFile(root: File, relativePath: String): File {
        val candidate = File(root, relativePath)
        if (!isPathWithinRoot(candidate, root)) {
            throw IOException("Torrent file path escapes root directory")
        }
        return candidate.canonicalFile
    }

    internal fun isAllowedHostHeader(hostHeader: String?, port: Int): Boolean {
        val h = hostHeader?.trim()?.lowercase(Locale.US) ?: return false
        return h == "127.0.0.1:$port" || h == "localhost:$port"
    }

    internal sealed class RouteResult {
        data object Forbidden : RouteResult()
        data object NotFound : RouteResult()
        data class Kept(val hash: String, val file: Int?) : RouteResult()
        data class Play(val hash: String, val file: Int) : RouteResult()
    }

    internal fun parseAuthorizedRoute(
        uri: String,
        hostHeader: String?,
        port: Int,
        expectedToken: String = urlToken,
    ): RouteResult {
        if (!isAllowedHostHeader(hostHeader, port)) return RouteResult.Forbidden
        val isKept = uri.startsWith("/k/")
        val isPlay = uri.startsWith("/t/")
        if (!isKept && !isPlay) return RouteResult.NotFound
        val parts = uri.substring(3).split("/")
        if (parts.size < 2) return RouteResult.Forbidden
        val providedToken = parts[0]
        if (!MessageDigest.isEqual(providedToken.toByteArray(Charsets.UTF_8), expectedToken.toByteArray(Charsets.UTF_8))) {
            return RouteResult.Forbidden
        }
        val hash = parts[1].lowercase(Locale.US)
        if (!isValidInfoHash(hash)) return RouteResult.NotFound
        return if (isKept) {
            RouteResult.Kept(hash, parts.getOrNull(2)?.toIntOrNull())
        } else {
            RouteResult.Play(hash, parts.getOrNull(2)?.toIntOrNull() ?: -1)
        }
    }

    internal sealed class ByteRangeResult {
        data object Unsatisfiable : ByteRangeResult()
        data class Valid(val start: Long, val end: Long, val ranged: Boolean) : ByteRangeResult()
    }

    internal fun parseByteRange(rangeHeader: String?, size: Long): ByteRangeResult {
        if (size <= 0L) return ByteRangeResult.Unsatisfiable
        if (rangeHeader == null || !rangeHeader.startsWith("bytes=")) {
            return ByteRangeResult.Valid(0L, size - 1L, ranged = false)
        }
        val spec = rangeHeader.removePrefix("bytes=").substringBefore(',').trim()
        val dash = spec.indexOf('-')
        if (dash < 0) return ByteRangeResult.Unsatisfiable
        val startPart = spec.substring(0, dash).trim()
        val endPart = spec.substring(dash + 1).trim()
        val start: Long
        val end: Long
        if (startPart.isEmpty()) {
            val suffix = endPart.toLongOrNull() ?: return ByteRangeResult.Unsatisfiable
            if (suffix <= 0L) return ByteRangeResult.Unsatisfiable
            start = maxOf(0L, size - suffix)
            end = size - 1L
        } else {
            start = startPart.toLongOrNull() ?: return ByteRangeResult.Unsatisfiable
            end = if (endPart.isEmpty()) {
                size - 1L
            } else {
                (endPart.toLongOrNull() ?: return ByteRangeResult.Unsatisfiable).coerceAtMost(size - 1L)
            }
        }
        if (start < 0L || start >= size || end < start) return ByteRangeResult.Unsatisfiable
        return ByteRangeResult.Valid(start, end, ranged = true)
    }

    // Well-known open trackers, added to every torrent alongside its own (as Stremio's server does):
    // many streams list few or none, and leave finding peers to the DHT
    private val OPEN_TRACKERS = listOf(
        "udp://tracker.opentrackr.org:1337/announce",
        "udp://open.stealth.si:80/announce",
        "udp://tracker.torrent.eu.org:451/announce",
        "udp://exodus.desync.com:6969/announce",
        "udp://open.demonii.com:1337/announce",
        "udp://explodie.org:6969/announce",
    )

    private var session: SessionManager? = null
    private var server: Server? = null
    private lateinit var dir: File
    private val worker = Executors.newSingleThreadExecutor()
    private val closeExecutor = Executors.newSingleThreadExecutor { task -> Thread(task, "dxbi-torrent-close").apply { isDaemon = true } }
    private val pendingRemovals = ConcurrentHashMap<String, Future<*>>()
    private val pieceLock = Object()
    private val alertListener by lazy {
        object : AlertListener {
            private val want = intArrayOf(AlertType.PIECE_FINISHED.swig(), AlertType.METADATA_RECEIVED.swig())
            override fun types(): IntArray = want
            override fun alert(alert: Alert<*>?) {
                synchronized(pieceLock) { pieceLock.notifyAll() }
            }
        }
    }

    /** A torrent's file being played or saved ([root]: the torrent's save folder) */
    private class Active(val hash: String, val handle: TorrentHandle, val info: TorrentInfo, val file: Int, val root: File) {
        val path: File = safeTorrentFile(root, info.files().filePath(file))
        val offset: Long = info.files().fileOffset(file)
        val size: Long = info.files().fileSize(file)
        val pieceLength: Int = info.pieceLength()
        @Volatile var closed = false
        // a download's: playback stopping leaves it be
        @Volatile var kept = false
    }

    /**
     * Files being saved for offline, by their download's own address ([keyOf]): one per film or episode.
     * Those of one torrent (a season pack) share its handle and folder.
     */
    private val kept = ConcurrentHashMap<String, Active>()
    private val keptLocks = ConcurrentHashMap<String, Any>()
    // (torrents paused because none of their downloads is running: a handle pauses as a whole)
    private val pausedHashes = ConcurrentHashMap.newKeySet<String>()

    private fun keptOf(hash: String): List<Active> = kept.values.filter { it.hash == hash }.distinct()
    private fun lockOf(hash: String): Any = keptLocks.getOrPut(hash) { Any() }

    /** A download's own address, without its trackers: the same download every time */
    private fun keyOf(uri: Uri): String =
        "${uri.authority?.lowercase()}|${uri.getQueryParameter("f") ?: "-1"}|${uri.getQueryParameter("n").orEmpty()}"

    private fun resumeHash(hash: String, handle: TorrentHandle) {
        if (pausedHashes.remove(hash)) runCatching { handle.resume() }
    }

    /** Only the files something still reads are fetched: the downloads' and the one playing */
    private fun prioritize(hash: String) {
        val users = keptOf(hash) + listOfNotNull(active?.takeIf { it.hash == hash && !it.closed })
        val a = users.firstOrNull() ?: return
        val files = users.filter { it.handle == a.handle }.map { it.file }.toSet()
        runCatching { a.handle.prioritizeFiles(Array(a.info.files().numFiles()) { if (it in files) Priority.DEFAULT else Priority.IGNORE }) }
    }

    @Volatile private var active: Active? = null
    // (what's being opened: "<hash>/<file asked for>", so another episode of the same torrent is another opening)
    private val lookups = TorrentLookups()
    private val opening: String? get() = lookups.current?.key
    @Volatile private var failure: String? = null

    /** Set up once: the download folder (emptied) and the session */
    @Synchronized
    private fun ensure(context: Context) {
        if (session != null) return
        dir = File(context.cacheDir, "torrents")
        dir.deleteRecursively()
        dir.mkdirs()
        val settings = SettingsPack()
            .listenInterfaces("0.0.0.0:6881,[::]:6881")
            .connectionsLimit(120)
            .activeDownloads(8)
        val s = SessionManager(false)
        s.addListener(alertListener)
        s.start(SessionParams(settings))
        session = s
        server = Server().also { it.start(NanoHTTPD.SOCKET_READ_TIMEOUT, true) }
        Log.i(TAG, "engine up, web server on ${server!!.listeningPort}")
    }

    /**
     * Starts fetching [infoHash] (file [fileIdx], or the biggest video in it when -1) and returns the
     * address the player reads it from. Getting the torrent's details from peers happens in the
     * background: the address answers once they're in.
     */
    fun open(context: Context, infoHash: String, fileIdx: Int, trackers: List<String>, nameHint: String): String {
        if (!isValidInfoHash(infoHash)) throw IllegalArgumentException("Invalid torrent infoHash")
        ensure(context)
        val hash = infoHash.lowercase(Locale.US)
        val file = if (fileIdx >= 0) fileIdx else -1
        val token = "$hash/$file"
        val current = active
        // (another episode of the torrent playing is another file: it opens afresh)
        // (asked for again while its details are still on their way: that lookup goes on)
        val onItsWay = current == null && opening == token && failure == null
        if (!onItsWay && (current == null || current.hash != hash || (file >= 0 && current.file != file) || (opening != null && opening != token))) {
            close()
            synchronized(pieceLock) { failure = null }
            lookups.open(token) { start(hash, file, trackers, nameHint, it) }
        }
        return "http://127.0.0.1:${server!!.listeningPort}/t/$urlToken/$token"
    }

    // (under the torrent's lock: a download of the same torrent starting at the same time shares its handle)
    private fun start(hash: String, fileIdx: Int, trackers: List<String>, nameHint: String, me: TorrentLookups.Opening) = synchronized(lockOf(hash)) {
        startLocked(hash, fileIdx, trackers, nameHint, me)
    }

    /** Why [me] can't play; one that was cancelled or replaced says nothing about the one opening now */
    private fun fail(me: TorrentLookups.Opening, why: String) = synchronized(pieceLock) {
        if (lookups.isCurrent(me)) failure = why
        pieceLock.notifyAll()
    }

    /** [a] plays now, unless [me] was closed or replaced meanwhile */
    private fun play(me: TorrentLookups.Opening, a: Active): Boolean = synchronized(pieceLock) {
        if (!lookups.isCurrent(me)) return false
        active = a
        pieceLock.notifyAll()
        true
    }

    private fun startLocked(hash: String, fileIdx: Int, trackers: List<String>, nameHint: String, me: TorrentLookups.Opening) {
        val s = session ?: return
        if (!lookups.isCurrent(me)) return
        try {
            // being downloaded already (this file or another of the torrent's): played from that copy, which
            // stays when playback stops
            keptOf(hash).firstOrNull()?.let { k ->
                val files = k.info.files()
                val pick = if (fileIdx in 0 until files.numFiles()) fileIdx else chooseFile(k.info, nameHint)
                resumeHash(hash, k.handle)
                if (play(me, keptOf(hash).firstOrNull { it.file == pick } ?: Active(hash, k.handle, k.info, pick, k.root))) prioritize(hash)
                return
            }
            val allTrackers = (trackers.take(30) + OPEN_TRACKERS).distinct()
            val magnet = buildString {
                append("magnet:?xt=urn:btih:").append(hash)
                for (t in allTrackers) append("&tr=").append(java.net.URLEncoder.encode(t, "UTF-8"))
            }
            // the torrent's file list and pieces, from peers (DHT and the stream's trackers)
            // (cancelling it interrupts the wait: it lets go of the torrent and answers null at once)
            lookups.asking(me)
            val bytes = s.fetchMagnet(magnet, METADATA_TIMEOUT_S, dir)
            if (!lookups.isCurrent(me)) return
            if (bytes == null) return fail(me, "No peers answered for this torrent. Try another stream.")
            if (!isMetadataSizeAllowed(bytes)) return fail(me, "Torrent metadata is too large. Try another stream.")
            pendingRemovals[hash]?.let { runCatching { it.get() } }
            if (!lookups.isCurrent(me)) return
            val info = TorrentInfo.bdecode(bytes)
            val files = info.files()
            val pick = if (fileIdx in 0 until files.numFiles()) fileIdx else chooseFile(info, nameHint)
            // only the file being watched is downloaded
            val priorities = Array(files.numFiles()) { if (it == pick) Priority.DEFAULT else Priority.IGNORE }
            s.download(info, dir, null, priorities, null, TorrentFlags.SEQUENTIAL_DOWNLOAD)
            val handle = s.find(Sha1Hash.parseHex(hash)) ?: return fail(me, "Couldn't start the torrent.")
            handle.setFlags(TorrentFlags.SEQUENTIAL_DOWNLOAD)
            // the torrent's details don't carry the trackers: give them back, and ask them for peers now
            for (t in allTrackers) handle.addTracker(AnnounceEntry(t))
            handle.forceReannounce()
            handle.forceDHTAnnounce()
            val a = Active(hash, handle, info, pick, dir)
            // the start and the very end first: players read a file's index (MP4's moov, MKV's cues)
            // from either end before playing
            val first = a.offset / a.pieceLength
            val last = (a.offset + a.size - 1) / a.pieceLength
            for (p in first..minOf(last, first + READ_AHEAD_PIECES)) handle.setPieceDeadline(p.toInt(), 300 + (p - first).toInt() * 150)
            for (p in maxOf(first, last - 1)..last) handle.setPieceDeadline(p.toInt(), 600)
            if (!play(me, a)) { s.remove(handle, SessionHandle.DELETE_FILES); return }
            Log.i(TAG, "playing ${files.filePath(pick)} (${a.size / 1048576} MB)")
        } catch (e: Exception) {
            Log.w(TAG, "couldn't open $hash", e)
            fail(me, "Couldn't open this torrent.")
        }
    }

    // Stremio sends the file to play; when it doesn't, the biggest video file is the film/episode
    private fun chooseFile(info: TorrentInfo, nameHint: String): Int {
        val files = info.files()
        val videos = (0 until files.numFiles()).filter { Regex("""\.(mkv|mp4|m4v|avi|mov|webm|ts|m2ts|wmv|flv)$""", RegexOption.IGNORE_CASE).containsMatchIn(files.fileName(it)) }
        val pool = videos.ifEmpty { (0 until files.numFiles()).toList() }
        val hinted = if (nameHint.isNotBlank()) pool.filter { files.fileName(it).contains(nameHint, ignoreCase = true) } else emptyList()
        return (hinted.ifEmpty { pool }).maxByOrNull { files.fileSize(it) } ?: 0
    }

    /** Stops the download and deletes it off the UI thread (unless it's also being saved for offline) */
    fun close() {
        val a = synchronized(pieceLock) {
            lookups.cancel()
            active.also { active = null; pieceLock.notifyAll() }
        } ?: return
        if (a.kept) return
        a.closed = true
        // (another episode of this torrent is being saved: the handle stays, only this file stops)
        if (keptOf(a.hash).any { it.handle == a.handle }) {
            worker.execute { synchronized(lockOf(a.hash)) { prioritize(a.hash) } }
            return
        }
        val task = CompletableFuture<Unit>()
        pendingRemovals[a.hash] = task
        try {
            closeExecutor.execute {
                try {
                    session?.remove(a.handle, SessionHandle.DELETE_FILES)
                    Log.i(TAG, "closed ${a.hash}")
                } catch (_: Exception) {
                } finally {
                    task.complete(Unit)
                    pendingRemovals.remove(a.hash, task)
                }
            }
        } catch (_: Exception) {
            task.complete(Unit)
            pendingRemovals.remove(a.hash, task)
        }
    }

    // ---- Downloads (phones) ----

    /** The address a download of [infoHash] is saved under: the same every time, whatever port the web server gets */
    fun downloadUri(infoHash: String, fileIdx: Int, trackers: List<String>, nameHint: String): String =
        Uri.Builder().scheme(SCHEME).authority(infoHash.lowercase())
            .appendQueryParameter("f", fileIdx.toString())
            .appendQueryParameter("n", nameHint)
            .apply { trackers.take(30).forEach { appendQueryParameter("tr", it) } }
            .build().toString()

    fun hashOf(uri: String): String? = Uri.parse(uri).takeIf { it.scheme == SCHEME }?.authority?.lowercase()

    private fun address(hash: String, file: Int): Uri = Uri.parse("http://127.0.0.1:${server!!.listeningPort}/k/$urlToken/$hash/$file")

    /**
     * Where the downloader reads a [downloadUri] from right now: starts (or carries on) fetching it into
     * [dir], first getting the torrent's details from peers when they aren't saved yet. Blocks; throws
     * when it can't, and the downloader tries again.
     */
    fun resolveDownload(context: Context, uri: Uri, dir: File): Uri {
        ensure(context)
        val hash = uri.authority?.lowercase(Locale.US)?.takeIf(::isValidInfoHash) ?: throw IOException("Not a torrent")
        val key = keyOf(uri)
        val fileIdx = uri.getQueryParameter("f")?.toIntOrNull() ?: -1
        synchronized(lockOf(hash)) {
            pendingRemovals[hash]?.let { runCatching { it.get() } }
            kept[key]?.let { k ->
                resumeHash(hash, k.handle)
                return address(hash, k.file)
            }
            val s = session ?: throw IOException("The torrent engine isn't running")
            // the torrent is in already (playing, or another of its episodes being saved): this file joins its
            // handle, and the one playing right now carries on as the download
            (keptOf(hash).firstOrNull() ?: active?.takeIf { it.hash == hash && !it.closed })?.let { shared ->
                val files = shared.info.files()
                val pick = if (fileIdx in 0 until files.numFiles()) fileIdx else chooseFile(shared.info, uri.getQueryParameter("n").orEmpty())
                val playing = active?.takeIf { it.hash == hash && it.handle == shared.handle && it.file == pick && !it.closed }
                val a = keptOf(hash).firstOrNull { it.file == pick } ?: playing ?: Active(hash, shared.handle, shared.info, pick, shared.root)
                a.kept = true
                kept[key] = a
                prioritize(hash)
                resumeHash(hash, shared.handle)
                Log.i(TAG, "downloading ${files.filePath(pick)} with the torrent's other files")
                return address(hash, pick)
            }
            val trackers = uri.getQueryParameters("tr").filter { it.isNotEmpty() }
            val allTrackers = (trackers + OPEN_TRACKERS).distinct()
            dir.mkdirs()
            // the torrent's details, from the last time or from peers (DHT and the stream's trackers)
            val saved = File(dir, "$hash.torrent")
            val bytes = saved.takeIf { it.length() in 1L..MAX_METADATA_BYTES.toLong() }?.readBytes() ?: run {
                val magnet = buildString {
                    append("magnet:?xt=urn:btih:").append(hash)
                    for (t in allTrackers) append("&tr=").append(java.net.URLEncoder.encode(t, "UTF-8"))
                }
                s.fetchMagnet(magnet, METADATA_TIMEOUT_S, dir)?.also { fetched ->
                    if (!isMetadataSizeAllowed(fetched)) throw IOException("Torrent metadata too large")
                    runCatching { saved.writeBytes(fetched) }
                }
            } ?: throw IOException("No peers answered for this torrent")
            if (!isMetadataSizeAllowed(bytes)) throw IOException("Torrent metadata too large")
            val info = TorrentInfo.bdecode(bytes)
            val files = info.files()
            val pick = if (fileIdx in 0 until files.numFiles()) fileIdx else chooseFile(info, uri.getQueryParameter("n").orEmpty())
            val priorities = Array(files.numFiles()) { if (it == pick) Priority.DEFAULT else Priority.IGNORE }
            val data = File(dir, hash)
            // (what's already in the folder from before is checked and kept)
            s.download(info, data, null, priorities, null, TorrentFlags.SEQUENTIAL_DOWNLOAD)
            val handle = s.find(Sha1Hash.parseHex(hash)) ?: throw IOException("Couldn't start the torrent")
            handle.unsetFlags(TorrentFlags.AUTO_MANAGED)
            handle.setFlags(TorrentFlags.SEQUENTIAL_DOWNLOAD)
            handle.resume()
            for (t in allTrackers) handle.addTracker(AnnounceEntry(t))
            handle.forceReannounce()
            handle.forceDHTAnnounce()
            val a = Active(hash, handle, info, pick, data).apply { this.kept = true }
            kept[key] = a
            pausedHashes.remove(hash)
            Log.i(TAG, "downloading ${files.filePath(pick)} (${a.size / 1048576} MB)")
            return address(hash, pick)
        }
    }

    /**
     * Downloads that aren't running (paused, waiting for Wi-Fi, queued) stop fetching too: only
     * [running] carry on, and they start again when the downloader next reads them.
     */
    fun keepRunning(running: Set<String>) {
        for (a in kept.values.distinctBy { it.hash }) {
            val hash = a.hash
            // (a torrent pauses as a whole: it runs while any of its downloads does, or while it plays)
            if (hash in running || hash in pausedHashes || active?.hash == hash) continue
            runCatching { a.handle.pause() }
            pausedHashes += hash
        }
    }

    /**
     * A download ([uri]: its [downloadUri]) that's finished or been deleted: its file stops being fetched,
     * and the torrent's own copy goes once no other download of the torrent (another episode of a season
     * pack) nor the player still uses it. [inUse]: Downloads knows of another download of this torrent not
     * started here yet (queued): its files stay too.
     */
    fun drop(context: Context, uri: String, dir: File, inUse: Boolean = false) {
        val u = Uri.parse(uri)
        val hash = hashOf(uri)?.takeIf { it.matches(Regex("[0-9a-f]{40}")) } ?: return
        val key = keyOf(u)
        worker.execute {
            synchronized(lockOf(hash)) {
                val a = kept.remove(key)
                val playing = active?.takeIf { it.hash == hash && !it.closed }
                if (a != null && kept.values.none { it === a }) {
                    a.kept = false
                    if (playing !== a) a.closed = true
                }
                if (keptOf(hash).isNotEmpty()) {
                    prioritize(hash)
                    Log.i(TAG, "dropped download $key (the torrent's other downloads go on)")
                    return@synchronized
                }
                pausedHashes.remove(hash)
                if (playing != null && (a == null || playing.handle == a.handle)) {
                    // (playing from it: playback stopping removes the torrent and its files)
                    prioritize(hash)
                } else if (a != null) {
                    // (DELETE_FILES deletes every file of the torrent: the queued episodes' parts too)
                    runCatching { if (inUse) session?.remove(a.handle) else session?.remove(a.handle, SessionHandle.DELETE_FILES) }
                }
                if (inUse) {
                    Log.i(TAG, "dropped download $key (the torrent's queued downloads keep its folder)")
                    return@synchronized
                }
                if (playing == null || playing.root != File(dir, hash)) File(dir, hash).deleteRecursively()
                File(dir, "$hash.torrent").delete()
                Log.i(TAG, "dropped download $key")
            }
        }
    }

    /** Clears out torrents left in [dir] by downloads that are no longer there ([wanted]: the ones that are) */
    fun tidy(dir: File, wanted: Set<String>) {
        worker.execute {
            dir.listFiles()?.forEach { f ->
                val hash = f.name.removeSuffix(".torrent")
                if (hash.matches(Regex("[0-9a-f]{40}")) && hash !in wanted && keptOf(hash).isEmpty() && active?.hash != hash) f.deleteRecursively()
            }
        }
    }

    /** For the player's status line: "Finding peers…", "12 peers · 2.4 MB/s", or why it failed */
    fun status(): String? {
        failure?.let { return it }
        val a = active ?: return if (opening != null) "Finding peers…" else null
        return try {
            val st = a.handle.status()
            val rate = st.downloadPayloadRate() / 1048576.0
            "${st.numPeers()} peer${if (st.numPeers() == 1) "" else "s"} · ${"%.1f".format(rate)} MB/s"
        } catch (_: Exception) { null }
    }

    fun failed(): String? = failure

    // ---- Reading the file as it arrives ----

    /** Waits until [piece] is downloaded (woken immediately by libtorrent PIECE_FINISHED alerts) */
    private fun await(a: Active, piece: Int): Boolean {
        if (a.closed) return false
        if (a.handle.havePiece(piece)) return true
        val lastPiece = ((a.offset + a.size - 1) / a.pieceLength).toInt()
        for (p in piece..minOf(lastPiece, piece + READ_AHEAD_PIECES)) a.handle.setPieceDeadline(p, (p - piece) * 200)
        val until = System.currentTimeMillis() + if (a.kept && active !== a) KEPT_PIECE_WAIT_MS else PIECE_WAIT_MS
        synchronized(pieceLock) {
            while (!a.closed) {
                if (a.handle.havePiece(piece)) return true
                val left = until - System.currentTimeMillis()
                if (left <= 0) break
                pieceLock.wait(minOf(left, 250L))
            }
        }
        return if (a.closed) false else a.handle.havePiece(piece)
    }

    /** The file from [start], handed over piece by piece as each one arrives */
    private class PieceStream(private val a: Active, start: Long, private val end: Long) : InputStream() {
        private var pos = start
        private var raf: RandomAccessFile? = null

        override fun read(): Int {
            val one = ByteArray(1)
            return if (read(one, 0, 1) == 1) one[0].toInt() and 0xff else -1
        }

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (pos > end || a.closed) return -1
            val piece = ((a.offset + pos) / a.pieceLength).toInt()
            if (!await(a, piece)) return -1
            // as far as the end of this piece (the next may not be here yet)
            val pieceEnd = (piece.toLong() + 1) * a.pieceLength - a.offset
            val n = minOf(len.toLong(), end - pos + 1, pieceEnd - pos).toInt()
            val file = raf ?: run {
                if (!isPathWithinRoot(a.path, a.root)) throw IOException("Torrent file path escapes root directory")
                RandomAccessFile(a.path, "r").also { raf = it }
            }
            file.seek(pos)
            val got = file.read(b, off, n)
            if (got > 0) pos += got
            return got
        }

        override fun close() {
            try { raf?.close() } catch (_: Exception) { }
        }
    }

    private class BoundedAsyncRunner(maxThreads: Int = MAX_HTTP_CONNECTIONS) : NanoHTTPD.AsyncRunner {
        private val pool = ThreadPoolExecutor(
            0,
            maxThreads,
            60L,
            TimeUnit.SECONDS,
            SynchronousQueue(),
        ) { r -> Thread(r, "dxbi-torrent-http").apply { isDaemon = true } }
        private val running = java.util.Collections.synchronizedSet(HashSet<NanoHTTPD.ClientHandler>())

        override fun closeAll() {
            val snapshot = synchronized(running) { running.toList() }
            for (handler in snapshot) handler.close()
            pool.shutdownNow()
        }

        override fun closed(clientHandler: NanoHTTPD.ClientHandler) {
            running.remove(clientHandler)
        }

        override fun exec(code: NanoHTTPD.ClientHandler) {
            running.add(code)
            try {
                pool.execute(code)
            } catch (_: java.util.concurrent.RejectedExecutionException) {
                running.remove(code)
                code.close()
            }
        }
    }

    private class Server : NanoHTTPD("127.0.0.1", 0) {
        init {
            setAsyncRunner(BoundedAsyncRunner(MAX_HTTP_CONNECTIONS))
        }

        override fun serve(session: IHTTPSession): Response {
            return when (val route = parseAuthorizedRoute(session.uri, session.headers["host"], listeningPort)) {
                RouteResult.Forbidden -> newFixedLengthResponse(Response.Status.FORBIDDEN, MIME_PLAINTEXT, "forbidden")
                RouteResult.NotFound -> newFixedLengthResponse(Response.Status.NOT_FOUND, MIME_PLAINTEXT, "not found")
                is RouteResult.Kept -> {
                    val a = kept.values.firstOrNull { it.hash == route.hash && (route.file == null || it.file == route.file) }
                        ?: return newFixedLengthResponse(Response.Status.NOT_FOUND, MIME_PLAINTEXT, "not downloading")
                    send(a, session)
                }
                is RouteResult.Play -> {
                    val hash = route.hash
                    val file = route.file
                    val playKey = "$hash/$file"
                    fun matches(a: Active?) = a != null && a.hash == hash && (file < 0 || a.file == file)
                    // the torrent's details can take a while to arrive from peers: the player's first request waits
                    // (counted from when they were asked for, not from when this torrent was picked)
                    val askedAt = System.currentTimeMillis()
                    var a: Active?
                    synchronized(pieceLock) {
                        while (true) {
                            a = active
                            if (matches(a) || failure != null || opening != playKey) break
                            val left = lookups.timeLeft(playKey, askedAt, (METADATA_TIMEOUT_S + 5) * 1000L)
                            if (left <= 0) break
                            pieceLock.wait(minOf(left, 250L))
                        }
                    }
                    if (!matches(a)) return newFixedLengthResponse(Response.Status.NOT_FOUND, MIME_PLAINTEXT, failure ?: "not playing")
                    send(a!!, session)
                }
            }
        }

        private fun send(a: Active, session: IHTTPSession): Response {
            // the file is created as soon as the download starts; wait for it to exist
            for (i in 0 until 50) { if (a.path.exists()) break; Thread.sleep(100) }
            if (!isPathWithinRoot(a.path, a.root)) {
                return newFixedLengthResponse(Response.Status.FORBIDDEN, MIME_PLAINTEXT, "forbidden")
            }

            val size = a.size
            val parsedRange = parseByteRange(session.headers["range"], size)
            if (parsedRange !is ByteRangeResult.Valid) {
                return newFixedLengthResponse(Response.Status.RANGE_NOT_SATISFIABLE, MIME_PLAINTEXT, "").apply {
                    addHeader("Content-Range", "bytes */${size.coerceAtLeast(0L)}")
                }
            }
            val start = parsedRange.start
            val end = parsedRange.end
            val ranged = parsedRange.ranged
            val length = end - start + 1
            val response = newFixedLengthResponse(if (ranged) Response.Status.PARTIAL_CONTENT else Response.Status.OK, mime(a.path.name), PieceStream(a, start, end), length)
            response.addHeader("Accept-Ranges", "bytes")
            if (ranged) response.addHeader("Content-Range", "bytes $start-$end/$size")
            return response
        }

        private fun mime(name: String): String = when (name.substringAfterLast('.').lowercase()) {
            "mp4", "m4v" -> "video/mp4"
            "webm" -> "video/webm"
            "avi" -> "video/x-msvideo"
            "ts", "m2ts" -> "video/mp2t"
            "mov" -> "video/quicktime"
            else -> "video/x-matroska"
        }
    }
}
