package com.notdxbi.dxbi.tv.playback

import android.app.ActivityManager
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.media3.common.C
import androidx.media3.common.ParserException
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSourceException
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.HttpDataSource
import androidx.media3.datasource.TransferListener
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.LoadControl
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit
import com.notdxbi.dxbi.tv.Controls
import com.notdxbi.dxbi.tv.PlaybackBus
import com.notdxbi.dxbi.tv.PlayerHost
import com.notdxbi.dxbi.tv.diagnostics.VeraCrashLog
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.diagnostics.veraNativeTraits

/**
 * Vera (REV 88), the phone's player for a stream from the internet (a debrid or CDN link; not a torrent, a download, or an
 * HLS/DASH stream, which keep the player's own ways):
 * - a lost or stalled connection is retried for up to a minute, from the byte it had got to, while what's buffered plays on;
 *   with no network at all, "Waiting for the connection…" for up to two minutes; then once more from a fresh request, and
 *   only then the player closes as before;
 * - 90 seconds buffered ahead (within a share of the app's memory), 10 seconds kept behind when they take under a quarter
 *   of it; a stop on a connection slower than the file waits for more, so there are fewer (VeraLoadControl);
 * - a lighter stream offered when the connection is far too slow, on the loading screen already (VeraSlowStart), or after stops;
 * - how the playback went, for the problem log: one entry when it started slowly, stalled or had to reconnect, and a count
 *   of the day's streamed playbacks.
 *
 * Thin Android/ExoPlayer/OkHttp/View adapter over [PlaybackHealthEngine] (main looper) and [RetryEpisodeTracker] (loader thread).
 */
@UnstableApi
internal class VeraPlayback(
    private val host: PlayerHost,
    private val stream: JSONObject,
    saved: Boolean,
    private val tv: Boolean = false,
    /** Asks the page for a copy that answers, before a button for it shows (phone); with how many it asked */
    private val prepareSwitch: (suspend (PlaybackHealthEngine.Effect.PrepareSwitch) -> Pair<PreparedSwitchOffer?, Int>)? = null,
) {
    private val activity get() = host.activity
    private val url = stream.optString("url")
    /** Only a stream from the internet, played as one file */
    val streaming = !saved && !stream.optBoolean("torrent") && stream.optString("offline").isEmpty() &&
        VeraMediaType.of(
            url,
            contentType = stream.optString("mimeType").ifEmpty { null },
            resolvedUrl = stream.optString("resolvedUrl").ifEmpty { null },
        ) == null &&
        Uri.parse(url).let { (it.scheme == "http" || it.scheme == "https") && Util.inferContentType(it) == C.CONTENT_TYPE_OTHER }
    private val main = Handler(Looper.getMainLooper())
    private val scope = CoroutineScope(Dispatchers.Main.immediate + SupervisorJob())
    private var exo: ExoPlayer? = null
    private var client: OkHttpClient? = null
    private var closed = false
    private var listening = false
    // (REV 104: the timed hand-over this player is, 0 for none)
    private var timing = 0
    private var pending: (() -> Unit)? = null

    // (REV 91: passive wire-throughput measurement on the main stream URL only, immune to full-buffer backpressure)
    private val throughput = VeraThroughput()

    private val learner = object : NetSpeedLearner {
        override fun recordStall(bucket: String, handle: Long?, stallMbps: Double, fileMbps: Double, lineMbps: Double?): VeraStallVerdict =
            VeraNetSpeed.recordStall(activity, bucket, handle, stallMbps, fileMbps, lineMbps)

        override fun recordHealthy(bucket: String, handle: Long?, downMbps: Double) {
            VeraNetSpeed.recordHealthy(activity, bucket, handle, downMbps)
        }

        override fun recordPlayed(bucket: String, handle: Long?, fileMbps: Double) {
            VeraNetSpeed.recordPlayed(activity, bucket, handle, fileMbps)
        }

        override fun peekRaw(bucket: String, handle: Long?): VeraRawNetSpeed? =
            VeraNetSpeed.peekRawFor(activity, bucket, handle)
    }

    private val retryTracker = RetryEpisodeTracker(clock = { SystemClock.elapsedRealtime() })

    private val health = PlaybackHealthEngine(
        streaming = streaming,
        throughput = throughput,
        qualities = parseQualityChoices(stream, "qualities"),
        // (the page's list for an offer to switch: in the picker's order, copies of the same resolution included.
        // The TV's Quality menu, where its toast points, only has the rows above)
        lighter = if (tv) emptyList() else parseQualityChoices(stream, "veraLighter"),
        initialFileMbps = parseInitialFileMbps(stream),
        tv = tv,
        sourceTries = stream.optInt("veraSourceTries", 0),
        prepareExternal = !tv && prepareSwitch != null,
        learner = learner,
        clock = { SystemClock.elapsedRealtime() },
        nanoClock = { System.nanoTime() },
        onLog = { msg -> android.util.Log.i("VeraPlayback", msg) },
    )

    private val network get() = health.network
    private val stallSince get() = health.stallSince
    private var reloadAt
        get() = health.reloadAt
        set(value) { health.reloadAt = value }

    private fun reloadWait(now: Long) = health.reloadWait(now)
    private fun endStall(now: Long) = execute(health.endStall(now))

    private fun syncDuration() {
        val d = exo?.duration ?: C.TIME_UNSET
        if (d != C.TIME_UNSET && d > 0L) health.durationMs = d
    }

    private fun execute(effects: List<PlaybackHealthEngine.Effect>) {
        for (effect in effects) {
            when (effect) {
                PlaybackHealthEngine.Effect.EvictPool -> poolExecutor.execute { client?.connectionPool?.evictAll() }
                PlaybackHealthEngine.Effect.MarkRecovered -> retryTracker.markRecovered()
                PlaybackHealthEngine.Effect.CancelGiveUp -> main.removeCallbacks(giveUp)
                is PlaybackHealthEngine.Effect.ScheduleGiveUp -> main.postDelayed(giveUp, effect.delayMs)
                is PlaybackHealthEngine.Effect.ScheduleReopenCooldown -> main.postDelayed({ health.onReopenCooldownElapsed() }, effect.delayMs)
                PlaybackHealthEngine.Effect.Reopen -> reopen()
                PlaybackHealthEngine.Effect.FinishWithFailure -> {
                    pending?.invoke()
                    pending = null
                }
                is PlaybackHealthEngine.Effect.ShowTvDowngradeToast -> host.flash(veraTvDowngradeToast(effect.choice), 5500L)
                is PlaybackHealthEngine.Effect.PrepareSwitch -> {
                    val ask = prepareSwitch ?: continue
                    scope.launch {
                        // (the page takes 6 s at most)
                        val (offer, probes) = withTimeoutOrNull(8_000L) { ask(effect) } ?: (null to 0)
                        android.util.Log.i("VeraPlayback", "start: ${effect.reason.key}, ${if (offer == null) "no copy answered" else "offers ${offer.choice.res}p"}, asked $probes")
                        health.onPrepareSwitchResult(effect.reason, offer, probes)
                    }
                }
                is PlaybackHealthEngine.Effect.RecordStall,
                is PlaybackHealthEngine.Effect.RecordHealthy,
                is PlaybackHealthEngine.Effect.RecordPlayed -> Unit
            }
        }
    }

    // ---- The connection

    /** The stream's own client: shorter waits (a debrid link's first byte can take 10-15 s), and no reused dead sockets */
    fun http(builder: OkHttpClient.Builder): OkHttpClient {
        if (!streaming) return builder.build()
        VeraHttp.noteContext(activity)
        val own = url.toHttpUrlOrNull()
        return builder
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(15, TimeUnit.SECONDS)
            // (REV 143: the network each socket was made on: one this playback made carries its epoch; one another client
            // made on the shared pool, a link check's or an earlier playback's, its stamp; one from another network, or of
            // unknown origin, counts for none: NetBudgetSpec.lean's connEpoch)
            .let { b -> VeraHttp.withConnEpochs(b, { throughput.epochNow() }, { mine, stamp -> throughput.connEpochOf(mine, stamp) }) }
            .addInterceptor { chain ->
                val request = chain.request()
                val response = chain.proceed(request)
                val curResolved = host.activeResolvedHint(url)?.toHttpUrlOrNull()
                if ((own != null && request.url == own) || (curResolved != null && request.url == curResolved)) {
                    val total = when (response.code) {
                        206 -> response.header("Content-Range")?.substringAfterLast('/')?.toLongOrNull() ?: -1L
                        200 -> response.body?.contentLength() ?: -1L
                        else -> -1L
                    }
                    // (before its first picture, and before a resume could land past its end, which counts as watched. Each answer:
                    // after a lost connection the link may have only a clip left)
                    val start = { runCatching { response.peekBody(512L).string() }.getOrElse { response.close(); throw it } }
                    if (response.isSuccessful && answers.clip(total, response.header("Content-Type"), start)) {
                        val why = VeraStandIn.whyOf(response.request.url.encodedPath)
                        response.close()
                        android.util.Log.i("VeraPlayback", "a notice clip of $total bytes instead of the video: $why")
                        throw VeraStandIn(why)
                    }
                    if (health.fileSizeBytes <= 0) health.fileSizeBytes = total
                }
                val from = request.header("Range")?.let { RANGE_BYTES_REGEX.find(it)?.groupValues?.get(1)?.toLongOrNull() } ?: 0L
                // (a server that ignores where to start sends the whole file again: Media3 would read and drop gigabytes)
                // (only once it plays: an MKV's index is read from the end before the first frame, which such a server can
                // still give, slowly, as it always could)
                if (response.code == 200 && from > RANGE_IGNORED_FROM && health.playing) {
                    response.close()
                    throw VeraRangeIgnored()
                }
                response
            }
            .build().also { client = it }
    }

    // (what the addon listed and what the page knows of the title: VeraStandIn)
    private val answers = VeraStandInAnswers(stream.optLong("veraSize", 0L), stream.optString("metaType") in setOf("movie", "series", "anime"), stream.optLong("veraRuntime", 0L))

    /** Where the film itself last was, null before it played: a notice clip that comes after a lost connection has a place of its own */
    var filmPlaceMs: Long? = null
        private set

    /** The video that came is a notice clip, by its length: only for a server that didn't say how big the file is */
    fun standIn(durationMs: Long): VeraStandIn? =
        if (streaming && answers.clipByLength(durationMs)) VeraStandIn(VeraStandIn.Why.UNKNOWN) else null

    /** Wraps the online data source to count main-stream wire bytes and TTFB (sidecar subtitles pass through untouched) */
    fun dataSource(online: DataSource.Factory): DataSource.Factory =
        if (!streaming) online else DataSource.Factory { VeraCountingDataSource(online.createDataSource(), url, throughput) }

    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(n: Network) = main.post {
            if (closed) return@post
            val (bucket, handle) = VeraNetSpeed.currentNetwork(activity)
            execute(health.onNetworkBack(bucket, handle))
        }.let { }

        override fun onLost(n: Network) = main.post {
            if (closed) return@post
            execute(health.onNetworkLost())
        }.let { }

        override fun onCapabilitiesChanged(n: Network, caps: NetworkCapabilities) = main.post {
            if (closed) return@post
            val handle = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) n.networkHandle else null
            execute(health.onCapabilitiesChanged(veraNetworkKind(caps), handle))
        }.let { }
    }

    // ---- Retries for the stream's own link (the playback thread)

    private val policy = object : DefaultLoadErrorHandlingPolicy() {
        override fun getRetryDelayMsFor(info: LoadErrorHandlingPolicy.LoadErrorInfo): Long {
            // (a subtitle file from an addon keeps the player's own retries)
            if (info.loadEventInfo.dataSpec.uri.toString() != url) return super.getRetryDelayMsFor(info)
            if (host.consumeResolvedHint(url) != null) {
                retryTracker.clearFatal()
                // (Vera: off the playback thread, as elsewhere: closing sockets can block)
                poolExecutor.execute { client?.connectionPool?.evictAll() }
                return 0L
            }
            val cause = veraCause(info.exception)
            val event = info.loadEventInfo
            val snapshot = health.retrySnapshot()
            val outcome = retryTracker.onLoadError(
                cause = cause,
                error = info.exception,
                loadTaskId = event.loadTaskId,
                bytesLoaded = event.bytesLoaded,
                retryAfterMs = retryAfter(info.exception),
                snapshot = snapshot,
            )
            outcome.episodeStarted?.let { startedCause ->
                main.post {
                    val cur = exo ?: return@post
                    health.onEpisodeStarted(startedCause, cur.bufferedPosition, cur.currentPosition)
                }
            }
            if (outcome.retried) main.post { health.onRetried() }
            if (outcome.evictPool) poolExecutor.execute { client?.connectionPool?.evictAll() }
            val delay = when (val d = outcome.decision) {
                RetryDecision.DelegateDefault -> super.getRetryDelayMsFor(info).also {
                    if (it == C.TIME_UNSET) retryTracker.recordDelegatedGiveUp(info.exception, cause.transient)
                }
                is RetryDecision.RetryAfter -> d.delayMs
                RetryDecision.GiveUp -> C.TIME_UNSET
            }
            android.util.Log.i(
                "VeraPlayback",
                "load failed: ${cause.word} (${info.exception.javaClass.simpleName}), try ${outcome.tries}, " +
                    (if (delay == C.TIME_UNSET) "giving up" else "again in $delay ms") + if (snapshot.online) "" else ", offline",
            )
            return delay
        }

        // (while an episode is open, the player waits for it rather than failing after its usual three tries)
        override fun getMinimumLoadableRetryCount(dataType: Int): Int =
            if (retryTracker.shouldKeepRetrying()) Int.MAX_VALUE else super.getMinimumLoadableRetryCount(dataType)
    }

    // (429 and 503 may say when to come back: between 1 and 30 s)
    private fun retryAfter(error: Throwable): Long? {
        var t: Throwable? = error
        for (i in 0 until 10) {
            val e = t ?: return null
            if (e is HttpDataSource.InvalidResponseCodeException) {
                if (e.responseCode != 429 && e.responseCode != 503) return null
                val value = e.headerFields.entries.firstOrNull { it.key.equals("Retry-After", ignoreCase = true) }?.value?.firstOrNull()
                return RetryEpisodeTracker.parseRetryAfterMs(value)
            }
            t = e.cause?.takeIf { it !== e }
        }
        return null
    }

    // ---- The player

    fun player(builder: ExoPlayer.Builder, sources: DefaultMediaSourceFactory) {
        if (!streaming) return
        sources.setLoadErrorHandlingPolicy(policy)
        // (the audio and subtitle tracks not playing aren't loaded: in a 4K file with four audio tracks they took much of the
        // buffer. Switching to other audio loads from where the video is, like a short seek. Subtitles: VeraOwnText)
        sources.setLoadOnlySelectedTracks(true)
        builder.setLoadControl(loadControl())
    }

    private fun loadControl(): LoadControl {
        val am = activity.getSystemService(ActivityManager::class.java)
        val heap = Runtime.getRuntime().maxMemory()
        // (the buffer is the app's own memory: a share of it, the player's own size on a phone with little)
        val bytes = if (tv) {
            veraTvBufferBytes(am?.isLowRamDevice != false, heap)
        } else if (am?.isLowRamDevice != false || heap < 384L * MIB) C.LENGTH_UNSET
            else (heap * 0.32).toLong().coerceIn(144L * MIB, 192L * MIB).toInt()
        // (10 s kept behind, so "back 10 s" doesn't load again, unless that would take the room the buffer ahead needs.
        // Media3 reads this once, when the player is built)
        val release = stream.optString("veraRelease")
        val heavy = veraNativeTraits(release).split(", ").contains("2160p") || REMUX_REGEX.containsMatchIn(release)
        val backMs = VeraSlowStart.backMs(bytes.toLong(), health.fileMbps(), heavy)
        return VeraLoadControl(veraLoadControl(bytes, backMs), fresh = stream.optBoolean("veraSlowStart")) {
            // (on the player's thread: slower than the file, by the last minute's bursts; unknown, as after a long pause: no.
            // Not by recentMbps, which counts the seconds nothing was asked for)
            throughput.lineMbps(SystemClock.elapsedRealtime())?.let { VeraNetSpeedCore.belowFile(it, health.fileMbps()) } == true
        }
    }

    /** Measured download line speed in bps (0 when unknown). */
    fun lineBps(): Long {
        val mbps = throughput.lineMbps(SystemClock.elapsedRealtime()) ?: throughput.networkMedianMbps() ?: return 0L
        return if (mbps.isFinite() && mbps > 0.0) (mbps * 1_000_000.0).toLong() else 0L
    }

    /** Current film average bitrate in bps (0 when unknown). */
    fun filmBps(): Long {
        val mbps = health.fileMbps()
        return if (mbps.isFinite() && mbps > 0.0) (mbps * 1_000_000.0).toLong() else 0L
    }

    /** True when the active transport is cellular (uses the smaller 8 MiB first-MKV burst cap). */
    fun isMobileData(): Boolean = network == "mobile data"

    fun started(exo: ExoPlayer) {
        // (a torrent, HLS or a download isn't timed: what counted for it mustn't go on to the next play)
        if (!streaming) return VeraPlayTiming.untimed()
        this.exo = exo
        timing = VeraPlayTiming.opened() // (REV 104)
        // (the Wi-Fi stays on with the screen off, for the small window and sound only; TV flavor lacks WAKE_LOCK)
        if (!tv) exo.setWakeMode(C.WAKE_MODE_NETWORK)
        val cm = activity.getSystemService(ConnectivityManager::class.java)
        val initialOnline = cm?.activeNetwork != null || cm == null
        val (bucket, handle) = if (cm != null) VeraNetSpeed.currentNetwork(activity) else ("other" to null)
        execute(health.onStarted(initialOnline, bucket, handle))
        if (cm != null) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) cm.registerDefaultNetworkCallback(callback, main)
                else cm.registerDefaultNetworkCallback(callback)
                listening = true
            } catch (_: Exception) { /* (too many callbacks in the app: the retries still run) */ }
        }
        exo.addListener(listener)
        main.post(tick)
    }

    // ---- A lost connection the retries couldn't bring back

    /** The player failed: true when this waits for the connection (or tries once more) instead of closing now */
    fun failed(error: PlaybackException, close: (PlaybackException) -> Unit): Boolean {
        if (!streaming || closed || exo == null) return false
        val (isOwnFatal, isFatalTransient) = retryTracker.matchFatal(error.cause)
        val res = health.onFailed(isOwnFatal, isFatalTransient)
        if (!res.handled) return false
        pending = { close(error) }
        execute(res.effects)
        return true
    }

    val waiting: Boolean get() = health.waiting

    private val giveUp = Runnable {
        if (closed) return@Runnable
        execute(health.onGiveUpTimeout())
    }

    // (once, from a fresh request: an addon's link makes a new one to the file)
    private fun reopen() {
        val exo = exo ?: return
        main.removeCallbacks(giveUp)
        retryTracker.reset()
        host.consumeResolvedHint(url)
        poolExecutor.execute { client?.connectionPool?.evictAll() }
        exo.seekTo(exo.currentPosition) // (and with it filmPlaceMs)
        exo.prepare()
    }

    // ---- What the viewer sees

    private var labelBuilt = false
    private val label by lazy {
        labelBuilt = true
        val density = activity.resources.displayMetrics.density
        val line = TextView(activity).apply {
            setTextColor(Color.WHITE)
            textSize = if (tv) 18f else 14f
            if (tv) {
                isFocusable = false
                isClickable = false
            }
        }
        val close = TextView(activity).apply {
            text = if (tv) "Press Back to close" else "Close"
            setTextColor(if (tv) 0xCCFFFFFF.toInt() else Color.WHITE)
            textSize = if (tv) 16f else 14f
            if (tv) {
                isFocusable = false
                isClickable = false
                (12 * density).toInt().let { setPadding(it * 2, 0, 0, 0) }
            } else {
                setTypeface(typeface, android.graphics.Typeface.BOLD)
                (8 * density).toInt().let { setPadding(it * 2, it, 0, it) }
                setOnClickListener { host.finishWith() }
            }
        }
        val box = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = GradientDrawable().apply { cornerRadius = 18 * density; setColor(0xB3000000.toInt()) }
            (8 * density).toInt().let { setPadding(it * 2, it, it * 2, it) }
            if (tv) {
                isFocusable = false
                isClickable = false
            }
            addView(line)
            addView(close)
            visibility = View.GONE
            translationY = 72 * density
        }
        activity.findViewById<ViewGroup>(android.R.id.content).addView(box,
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER))
        Triple(box, line, close)
    }

    /**
     * The phone's controls, which draw the offer to switch to a lighter stream (REV 92): on the loading screen when the
     * connection is far too slow, or after stops
     */
    var controls: Controls? = null
    private var offered: SwitchOfferUi? = null

    private fun acceptDowngrade() {
        val target = health.onDowngradeAccepted() ?: return
        val ui = health.acceptedOfferUi()
        PlaybackBus.veraSwitch = target.link
        PlaybackBus.veraSwitchLabel = ui?.switchLabel ?: veraDowngradeTier(target)
        PlaybackBus.veraSwitchMaxMbps = health.offerBudgetMbps
        PlaybackBus.veraSwitchSlowStart = health.offerFromStart && ui?.isSource != true
        PlaybackBus.veraSwitchSource = ui?.isSource == true
        PlaybackBus.veraSwitchExact = ui?.exact == true
        host.finishWith()
    }

    private fun renderUi(ui: PlaybackHealthEngine.UiState) {
        val text = ui.bannerText
        if (text != null || (labelBuilt && label.first.visibility == View.VISIBLE)) {
            val (box, line, close) = label
            box.visibility = if (text == null) View.GONE else View.VISIBLE
            if (text != null) line.text = text
            close.visibility = if (ui.showCloseButton) View.VISIBLE else View.GONE
        }
        renderDowngrade(ui.offerUi)
    }

    private fun renderDowngrade(ui: SwitchOfferUi?) {
        if (tv || ui == offered) return
        offered = ui
        controls?.lighterOffer(
            ui?.text,
            onSwitch = ::acceptDowngrade,
            onDismiss = { renderDowngrade(health.onDowngradeDismissed().offerUi) },
            headline = ui?.headline ?: "Slow connection",
        )
    }

    /** REV 92: true when this playback gave up while online because wire throughput was below the file's bitrate */
    fun gaveUpOnBandwidth(): Boolean {
        syncDuration()
        return health.gaveUpOnBandwidth()
    }

    private val tick = object : Runnable {
        override fun run() {
            if (closed) return
            val exo = exo ?: return
            if (exo.playbackState == Player.STATE_READY) filmPlaceMs = exo.currentPosition
            val pip = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && activity.isInPictureInPictureMode
            val res = health.onTick(
                PlaybackHealthEngine.TickInput(
                    playbackState = mapPlaybackState(exo.playbackState),
                    isPlaying = exo.isPlaying,
                    currentPositionMs = exo.currentPosition,
                    bufferedPositionMs = exo.bufferedPosition,
                    durationMs = exo.duration.takeIf { it != C.TIME_UNSET && it > 0L } ?: -1L,
                    inPip = pip,
                    curtainTimedOut = controls?.isCurtainTimedOut() == true,
                ),
            )
            execute(res.effects)
            renderUi(res.ui)
            main.postDelayed(this, 500)
        }
    }

    /**
     * The player rebuilds its video where it is (a subtitle that came later: PlayerActivity's
     * attachLateSubtitlesAndSelect): the wait for it to load again is neither a stall nor a slow connection
     */
    fun reloading() {
        syncDuration()
        execute(health.onReloading())
    }

    private val listener = object : Player.Listener {
        override fun onPlaybackStateChanged(state: Int) {
            val exo = exo ?: return
            syncDuration()
            val now = SystemClock.elapsedRealtime()
            when (state) {
                Player.STATE_BUFFERING -> {
                    if (stallSince == 0L && !reloadWait(now)) {
                        execute(health.onPlaybackStateChanged(PlaybackState.BUFFERING, exo.playWhenReady, now))
                    } else {
                        health.noteBufferingDuringEpisode(now)
                    }
                }
                Player.STATE_READY -> { reloadAt = 0L; endStall(now) }
                Player.STATE_IDLE -> execute(health.onPlaybackStateChanged(PlaybackState.IDLE, exo.playWhenReady, now))
                Player.STATE_ENDED -> execute(health.onPlaybackStateChanged(PlaybackState.ENDED, exo.playWhenReady, now))
            }
        }

        override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
            syncDuration()
            execute(health.onPlayWhenReadyChanged(playWhenReady))
        }

        override fun onPositionDiscontinuity(oldPosition: Player.PositionInfo, newPosition: Player.PositionInfo, reason: Int) {
            // (where the viewer wants to be, also when what loads there is a clip)
            if (reason == Player.DISCONTINUITY_REASON_SEEK) filmPlaceMs = newPosition.positionMs
            if (reason == Player.DISCONTINUITY_REASON_SEEK || reason == Player.DISCONTINUITY_REASON_SEEK_ADJUSTMENT) {
                syncDuration()
                execute(health.onSeek())
            }
        }

        override fun onRenderedFirstFrame() {
            if (health.onFirstFrame()) {
                // (REV 104: the play's times, from the tap to here)
                VeraPlayTiming.firstFrame(activity, throughput.ttfbMs(), network)
            }
        }

        override fun onIsPlayingChanged(isPlaying: Boolean) {
            if (health.onIsPlayingChanged(isPlaying)) {
                VeraPlayTiming.firstFrame(activity, throughput.ttfbMs(), network)
            }
        }
    }

    /** The player failed: what went wrong before, merged into the failure's own entry (then none of its own at the close) */
    fun withFailure(): Map<String, Any>? {
        syncDuration()
        return health.withFailure()
    }

    /** The player is closing (or another one replaced it): its entry, if anything went wrong, and the day's count */
    fun closing(positionMs: Long, durationMs: Long) {
        if (!streaming || closed) return
        val exoDuration = exo?.duration?.takeIf { it != C.TIME_UNSET && it > 0L } ?: -1L
        val res = health.onClosing(if (exoDuration > 0L) exoDuration else durationMs)
        res.troubleStats?.let { stats ->
            VeraCrashLog.record(
                activity, "player", "trouble", null, null,
                stream.optString("veraRelease").ifEmpty { null }, "http", stream.optString("veraLogAttempt").ifEmpty { null },
                title = stream.optString("veraLogTitle").ifEmpty { null }, position = (positionMs / 1000).toInt(),
                length = durationMs.takeIf { it > 0 }?.let { (it / 1000).toInt() }, startedUnder = stream.optString("veraLogAccount"),
                stats = stats,
            )
        }
        res.tallyPlayedSeconds?.let { VeraCrashLog.tally(activity, it) }
        release()
    }

    fun release() {
        if (closed) return
        closed = true
        // (REV 104: closed before its first picture, its times go)
        VeraPlayTiming.ended(timing)
        health.onRelease()
        scope.cancel()
        main.removeCallbacksAndMessages(null)
        exo?.removeListener(listener)
        if (listening) runCatching { activity.getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(callback) }
        listening = false
        if (labelBuilt) label.first.visibility = View.GONE
        renderDowngrade(null)
        controls = null
        pending = null
    }

    private companion object {
        const val MIB = 1024L * 1024
        const val RANGE_IGNORED_FROM = 64L * MIB
        val RANGE_BYTES_REGEX = Regex("^bytes=(\\d+)-")
        val REMUX_REGEX = Regex("remux\\b", RegexOption.IGNORE_CASE)
        val poolExecutor = java.util.concurrent.Executors.newSingleThreadExecutor { task -> Thread(task, "vera-pool-evict").apply { isDaemon = true } }

        fun mapPlaybackState(state: Int): PlaybackState = when (state) {
            Player.STATE_BUFFERING -> PlaybackState.BUFFERING
            Player.STATE_READY -> PlaybackState.READY
            Player.STATE_ENDED -> PlaybackState.ENDED
            else -> PlaybackState.IDLE
        }

        fun parseInitialFileMbps(stream: JSONObject): Double {
            val qs = stream.optJSONArray("qualities") ?: return 0.0
            for (i in 0 until qs.length()) {
                val q = qs.optJSONObject(i) ?: continue
                if (q.optBoolean("current")) {
                    val m = q.optDouble("mbps", 0.0)
                    if (m > 0.0) return m
                }
            }
            return 0.0
        }

        fun parseQualityChoices(stream: JSONObject, key: String): List<VeraQualityChoice> {
            val qs = stream.optJSONArray(key) ?: return emptyList()
            val out = ArrayList<VeraQualityChoice>(qs.length())
            for (i in 0 until qs.length()) {
                val q = qs.optJSONObject(i) ?: continue
                val link = q.optString("link")
                val label = q.optString("label")
                if (link.isEmpty()) continue
                out.add(
                    VeraQualityChoice(
                        link = link,
                        label = label,
                        res = q.optInt("res", 0),
                        mbps = q.optDouble("mbps", 0.0).takeIf { it.isFinite() && it > 0.0 } ?: 0.0,
                        current = q.optBoolean("current", false),
                    ),
                )
            }
            return out
        }
    }
}

/** A server answered a request from the middle of the file with the whole file */
internal class VeraRangeIgnored : IOException("the server ignored the range")

/** Active transport bucket name (shared with VeraNetSpeed and problem log's network words). */
internal fun veraNetworkKind(caps: NetworkCapabilities?): String = when {
    caps == null -> "no network"
    caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> "vpn"
    caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
    caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "mobile data"
    caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
    else -> "other"
}

/**
 * Why a load failed, in the problem log's fixed words (vera/sync/log-redact.js VERA_LOG_CAUSES): retried for a minute
 * (transient), once (refused: the page's spare streams come next), up to three times (other), or not at all (fatal).
 */
internal enum class VeraCause(val word: String, val transient: Boolean = false, val fatal: Boolean = false, val refused: Boolean = false) {
    TIMEOUT("timeout", transient = true),
    RESET("connection reset", transient = true),
    REFUSED_CONNECTION("connection refused", transient = true),
    DNS("no DNS", transient = true),
    CUT("cut off", transient = true),
    HTTP_408("HTTP 408", transient = true),
    HTTP_429("HTTP 429", transient = true),
    HTTP_5XX("HTTP 5xx", transient = true),
    HTTP_401("HTTP 401", fatal = true),
    HTTP_403("HTTP 403", refused = true),
    HTTP_404("HTTP 404", refused = true),
    HTTP_410("HTTP 410", refused = true),
    HTTP_416("HTTP 416", fatal = true),
    HTTP_OTHER("HTTP other"),
    RANGE("range ignored", refused = true),
    TLS("TLS", fatal = true),
    UNREADABLE("unreadable", fatal = true),
    CLIP("notice clip", fatal = true),
    OFFLINE("no network", transient = true),
    OTHER("other"),
}

/** The HTTP status a bad-status playback error carries (403, 404, 503…), from what it wraps; null when there's none */
internal fun veraHttpStatus(error: Throwable): Int? {
    var t: Throwable? = error
    for (i in 0 until 10) {
        val e = t ?: break
        if (e is HttpDataSource.InvalidResponseCodeException) return e.responseCode
        t = e.cause?.takeIf { it !== e }
    }
    return null
}

/** The cause, from the error and what it wraps (OkHttp's open errors come wrapped twice) */
internal fun veraCause(error: Throwable): VeraCause {
    var t: Throwable? = error
    for (i in 0 until 10) {
        val e = t ?: break
        when (e) {
            is HttpDataSource.InvalidResponseCodeException -> return when (val code = e.responseCode) {
                401 -> VeraCause.HTTP_401
                403 -> VeraCause.HTTP_403
                404 -> VeraCause.HTTP_404
                408 -> VeraCause.HTTP_408
                410 -> VeraCause.HTTP_410
                416 -> VeraCause.HTTP_416
                429 -> VeraCause.HTTP_429
                else -> if (code in 500..599) VeraCause.HTTP_5XX else VeraCause.HTTP_OTHER
            }
            is VeraRangeIgnored -> return VeraCause.RANGE
            is VeraStandIn -> return VeraCause.CLIP
            is ParserException -> return VeraCause.UNREADABLE
            is HttpDataSource.CleartextNotPermittedException -> return VeraCause.TLS
            is javax.net.ssl.SSLHandshakeException, is javax.net.ssl.SSLPeerUnverifiedException,
            is java.security.cert.CertificateException -> return VeraCause.TLS
            is java.net.SocketTimeoutException -> return VeraCause.TIMEOUT
            is java.net.UnknownHostException -> return VeraCause.DNS
            is java.net.ConnectException, is java.net.NoRouteToHostException -> return VeraCause.REFUSED_CONNECTION
            is java.io.EOFException -> return VeraCause.CUT
            // (OkHttp's "unexpected end of stream": the connection closed before the answer's length)
            is java.net.ProtocolException -> return VeraCause.CUT
            is java.net.SocketException -> return VeraCause.RESET
            // (a mobile network dropping mid-read: "Read error … Connection reset by peer")
            is javax.net.ssl.SSLException -> return VeraCause.RESET
            is java.io.InterruptedIOException -> return VeraCause.TIMEOUT
            is DataSourceException -> if (e.reason == PlaybackException.ERROR_CODE_IO_READ_POSITION_OUT_OF_RANGE) return VeraCause.HTTP_416
        }
        if (e.javaClass.name == "okhttp3.internal.http2.StreamResetException") return VeraCause.RESET
        t = e.cause?.takeIf { it !== e }
    }
    return VeraCause.OTHER
}

/**
 * REV 91: wraps Media3's online DataSource to measure wire throughput and TTFB on the stream's own URL only
 * (sidecar subtitles share the same factory and pass straight through).
 */
@UnstableApi
private class VeraCountingDataSource(
    private val upstream: DataSource,
    private val trackedUrl: String,
    private val throughput: VeraThroughput,
) : DataSource {
    private var tracked = false
    // (REV 143: the network it was opened on, VeraThroughput's epoch: reads from before a handoff don't count)
    private var epoch = 0

    override fun addTransferListener(transferListener: TransferListener) = upstream.addTransferListener(transferListener)

    override fun open(dataSpec: DataSpec): Long {
        tracked = dataSpec.uri.toString() == trackedUrl
        if (!tracked) return upstream.open(dataSpec)
        // (the network it's opened on is the one when the open began: one a handoff crosses counts for neither)
        val asked = throughput.epochNow()
        val t0 = SystemClock.elapsedRealtime()
        val length = upstream.open(dataSpec)
        // (and the socket it got: made on which network, the client's network interceptor says; none known counts for none)
        val conn = upstream.responseHeaders.entries.firstOrNull { it.key.equals(CONN_EPOCH_HEADER, ignoreCase = true) }
            ?.value?.firstOrNull()?.toIntOrNull() ?: -1
        epoch = throughput.onOpen(SystemClock.elapsedRealtime() - t0, asked, conn)
        return length
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (!tracked) return upstream.read(buffer, offset, length)
        val t0 = SystemClock.elapsedRealtime()
        val n = upstream.read(buffer, offset, length)
        if (n > 0) throughput.onRead(t0, SystemClock.elapsedRealtime(), n, epoch)
        return n
    }

    override fun getUri(): Uri? = upstream.uri

    override fun getResponseHeaders(): Map<String, List<String>> = upstream.responseHeaders

    override fun close() {
        if (tracked) throughput.onClose(epoch)
        tracked = false
        upstream.close()
    }
}

/**
 * REV 91: pure wire-throughput sampler for progressive HTTP VOD (no Android/Media3 dependencies, tested by VeraThroughputTest).
 * - Resets the active burst whenever ExoPlayer pauses > 80 ms between read() calls (buffer-full backpressure or seek),
 *   so memory-capped 4K playback never biases measured link speed down to the video's bitrate.
 * - Discards the first 512 KiB of each contiguous burst (eliminates OS TCP recv-buffer spikes and slow-start), and
 *   emits a sample once a post-warmup burst transfers >= 1 MiB across >= 500 ms (rolling over every 4 MiB).
 * - Keeps a 15-second 1-second-bucket sliding byte ring so stallMbps captures exact wire throughput over the 10 s
 *   preceding a stall (0 = server dropped/silent, 0 < stallMbps < fileMbps = bandwidth-starved).
 */
internal class VeraThroughput {
    private var firstTtfb = -1L
    private var prevReadEnd = -1L
    private var warmupBytes = 0L
    private var burstStart = -1L
    private var burstBytes = 0L
    private val samples = ArrayList<Double>(32)
    private val line = VeraLineWindow()
    // (REV 143: the samples since the last network change, and that change's count)
    private val netSamples = ArrayList<Double>(32)
    private var epoch = 0
    // (REV 143: each network epoch's start, System.nanoTime, and handle)
    private val nets = ArrayList<Pair<Long, Long?>>(4)
    // (since the video began to load, on this network: what a slow start is told by. A connection's own clock is
    // [connFlowMs]; [secondMs] and [secondBytes] are the second being filled)
    private var flowMs = 0L
    private var bestSecond = 0.0
    private var steadyMs = 0L
    private var steadyBytes = 0L
    private var connReadEnd = -1L
    private var connFlowMs = 0L
    private var secondMs = 0L
    private var secondBytes = 0L
    private val ringSec = LongArray(RING_BUCKETS) { -1L }
    private val ringBytes = LongArray(RING_BUCKETS)

    /** The current network epoch: the data source takes it before a (blocking) open */
    @Synchronized
    fun epochNow(): Int = epoch

    /**
     * A connection opened, asked for in epoch [askedIn] on a socket made in [connectedIn]: the epoch its reads and close
     * carry. One a network change crossed, or one on a socket from before the change (still pooled), gets -1, so nothing
     * it reads counts, and it leaves the current burst alone (NetBudgetSpec.lean's `admits`).
     */
    @Synchronized
    fun onOpen(ttfbMs: Long, askedIn: Int = epoch, connectedIn: Int = askedIn): Int {
        if (!veraAdmits(epoch, askedIn, connectedIn)) return -1
        if (firstTtfb < 0 && ttfbMs >= 0) firstTtfb = ttfbMs
        flushBurst(prevReadEnd)
        resetBurst()
        resetConnection()
        return epoch
    }

    @Synchronized
    fun onClose(openedIn: Int = epoch) {
        if (openedIn != epoch) return
        flushBurst(prevReadEnd)
        resetBurst()
        resetConnection()
    }

    @Synchronized
    fun onRead(startMs: Long, endMs: Long, bytes: Int, openedIn: Int = epoch) {
        if (bytes <= 0 || openedIn != epoch) return
        val sec = endMs / 1000L
        val idx = ((sec % RING_BUCKETS) + RING_BUCKETS).toInt() % RING_BUCKETS
        if (ringSec[idx] != sec) {
            ringSec[idx] = sec
            ringBytes[idx] = 0L
        }
        ringBytes[idx] += bytes.toLong()
        noteFlow(startMs, endMs, bytes)

        if (prevReadEnd >= 0 && startMs - prevReadEnd > IDLE_RESET_MS) {
            flushBurst(prevReadEnd)
            resetBurst()
        }
        prevReadEnd = endMs

        if (warmupBytes < WARMUP_BYTES) {
            warmupBytes += bytes.toLong()
            if (warmupBytes >= WARMUP_BYTES) {
                burstStart = endMs
                burstBytes = 0L
            }
            return
        }
        if (burstStart < 0) burstStart = startMs
        burstBytes += bytes.toLong()
        val elapsed = endMs - burstStart
        if (burstBytes >= ROLLOVER_BYTES && elapsed >= MIN_BURST_MS) {
            recordSample((burstBytes * 8.0) / (elapsed * 1000.0), endMs)
            burstStart = endMs
            burstBytes = 0L
        }
    }

    /**
     * One read, for [startFlow]. Only time in which data came counts: not the pause before a read (the player had
     * enough), and at most [MAX_READ_MS] of one that waited (a silent server isn't a slow connection).
     */
    private fun noteFlow(startMs: Long, endMs: Long, bytes: Int) {
        val from = if (connReadEnd >= 0 && startMs - connReadEnd <= IDLE_RESET_MS) connReadEnd else startMs
        val ms = (endMs - from).coerceIn(0L, MAX_READ_MS)
        connReadEnd = endMs
        flowMs += ms
        if (connFlowMs >= 1_000L) {
            steadyMs += ms
            steadyBytes += bytes.toLong()
        }
        connFlowMs += ms
        secondMs += ms
        secondBytes += bytes.toLong()
        if (secondMs >= 1_000L) {
            bestSecond = maxOf(bestSecond, (secondBytes * 8.0) / (secondMs * 1000.0))
            secondMs = 0L
            secondBytes = 0L
        }
    }

    private fun resetConnection() {
        connReadEnd = -1L
        connFlowMs = 0L
        secondMs = 0L
        secondBytes = 0L
    }

    /** What came in since the video began to load, on the current network (VeraSlowStart.tooSlow) */
    @Synchronized
    fun startFlow(): VeraStartFlow = VeraStartFlow(
        flowMs = flowMs,
        bestMbps = bestSecond,
        steadyMs = steadyMs,
        steadyMbps = if (steadyMs > 0L) (steadyBytes * 8.0) / (steadyMs * 1000.0) else 0.0,
    )

    /** The whole playback's (the problem log's downMbps) */
    @Synchronized
    fun medianMbps(): Double? = median(samples)

    /** (REV 143) Only what was measured since the last network change: the healthy speed the learner keeps */
    @Synchronized
    fun networkMedianMbps(): Double? = median(netSamples)

    private fun median(from: List<Double>): Double? {
        val all = ArrayList<Double>(from.size + 1)
        all.addAll(from)
        if (all.isEmpty() && burstStart >= 0 && burstBytes >= MIN_BURST_BYTES && prevReadEnd - burstStart >= MIN_BURST_MS) {
            all.add((burstBytes * 8.0) / ((prevReadEnd - burstStart) * 1000.0))
        }
        if (all.isEmpty()) return null
        all.sort()
        val mid = all.size / 2
        return if (all.size % 2 == 1) all[mid] else (all[mid - 1] + all[mid]) / 2.0
    }

    @Synchronized
    fun recentMbps(nowMs: Long, windowSec: Int = 10): Double {
        if (windowSec <= 0) return 0.0
        val nowSec = nowMs / 1000L
        val fromSec = nowSec - windowSec + 1L
        var total = 0L
        for (i in 0 until RING_BUCKETS) {
            if (ringSec[i] in fromSec..nowSec) total += ringBytes[i]
        }
        return (total * 8.0) / (windowSec * 1_000_000.0)
    }

    @Synchronized
    fun ttfbMs(): Long? = firstTtfb.takeIf { it >= 0 }

    private fun flushBurst(endMs: Long) {
        if (burstStart >= 0 && burstBytes >= MIN_BURST_BYTES && endMs > burstStart) {
            val elapsed = endMs - burstStart
            if (elapsed >= MIN_BURST_MS) recordSample((burstBytes * 8.0) / (elapsed * 1000.0), endMs)
        }
    }

    private fun recordSample(mbps: Double, atMs: Long) {
        if (!mbps.isFinite() || mbps <= 0.0) return
        if (samples.size >= MAX_SAMPLES) samples.removeAt(0)
        samples.add(mbps)
        if (netSamples.size >= MAX_SAMPLES) netSamples.removeAt(0)
        netSamples.add(mbps)
        line.add(atMs, mbps)
    }

    /**
     * (REV 143) The connection speed a stall is judged against: the median of the bursts measured on the current
     * network in the last minute (VeraLineWindow), null when there were none.
     */
    @Synchronized
    fun lineMbps(nowMs: Long): Double? {
        // (the burst in progress counts once it has measured enough, dated by its last read: a host that goes quiet
        // before the burst's first 4 MiB doesn't hide what the connection had shown)
        val active = if (burstStart >= 0 && burstBytes >= MIN_BURST_BYTES && prevReadEnd - burstStart >= MIN_BURST_MS)
            prevReadEnd to (burstBytes * 8.0) / ((prevReadEnd - burstStart) * 1000.0) else null
        return line.mbps(nowMs, active)
    }

    /** The playback's first network's handle: what a socket made before its first change must have been made on */
    @Synchronized
    fun firstNetwork(handle: Long?) {
        if (nets.isEmpty()) nets += Long.MIN_VALUE to handle
    }

    /** The network epoch a response's socket was made on, -1 for none it can count for: [veraConnEpoch] */
    @Synchronized
    fun connEpochOf(own: Int?, stamp: VeraHttp.VeraConnStamp?): Int = veraConnEpoch(own, nets, stamp)

    /**
     * (REV 143) The network changed: what was measured before no longer counts for [lineMbps], [networkMedianMbps] or
     * [recentMbps] ([medianMbps] keeps it), the burst in progress is dropped unmeasured, and reads and closes from
     * connections opened before are ignored (their epoch is the old one).
     */
    @Synchronized
    fun networkChanged(atNs: Long = System.nanoTime(), handle: Long? = null) {
        epoch++
        // (each epoch's start and handle: nets[e] is epoch e's, the first one from always)
        while (nets.size < epoch) nets += (if (nets.isEmpty()) Long.MIN_VALUE else atNs) to null
        nets += atNs to handle
        resetBurst()
        resetConnection()
        flowMs = 0L
        bestSecond = 0.0
        steadyMs = 0L
        steadyBytes = 0L
        ringSec.fill(-1L)
        ringBytes.fill(0L)
        netSamples.clear()
        line.networkChanged()
    }

    private fun resetBurst() {
        prevReadEnd = -1L
        warmupBytes = 0L
        burstStart = -1L
        burstBytes = 0L
    }

    private companion object {
        const val IDLE_RESET_MS = 80L
        const val WARMUP_BYTES = 512L * 1024
        const val MIN_BURST_BYTES = 1024L * 1024
        const val ROLLOVER_BYTES = 4L * 1024 * 1024
        const val MIN_BURST_MS = 500L
        const val MAX_SAMPLES = 32
        const val RING_BUCKETS = 15
        const val MAX_READ_MS = 500L
    }
}

/**
 * REV 143: one buffering episode writes to the learner at most once, the first try the learner takes, however many
 * 500 ms ticks it lasts (NetBudgetSpec.lean, section 13: gateStep; replayed against its fixture by VeraNetBudgetSpecTest).
 */
internal class VeraStallGate {
    private var open = false
    private var used = false

    /** A stall began */
    fun begin() {
        open = true
        used = false
    }

    /** Whether a try would reach the learner (NetBudgetSpec.lean's gateOpen) */
    fun isOpen(): Boolean = open && !used

    /**
     * A try: [write] runs only while the episode has written nothing, and answers whether the learner took it.
     * Taken, it is the episode's one write; refused (the stall didn't count after all), the gate stays open.
     * Answers whether it wrote.
     */
    fun attempt(write: () -> Boolean): Boolean {
        if (!open || used) return false
        used = write()
        return used
    }

    /** The stall ended */
    fun finish() {
        open = false
        used = false
    }
}

/**
 * REV 143: the bursts a stall is judged against, only from the current network and the last [WINDOW_MS]
 * (NetBudgetSpec.lean, section 14: lineSamples; replayed against its fixture by VeraNetBudgetSpecTest).
 * Times are SystemClock.elapsedRealtime(), so they only go forward.
 */
internal class VeraLineWindow {
    private val bursts = ArrayDeque<Pair<Long, Double>>()

    fun add(atMs: Long, mbps: Double) {
        if (!mbps.isFinite() || mbps <= 0.0) return
        while (bursts.isNotEmpty() && bursts.first().first + WINDOW_MS < atMs) bursts.removeFirst()
        bursts.addLast(atMs to mbps)
        while (bursts.size > MAX_BURSTS) bursts.removeFirst()
    }

    fun networkChanged() = bursts.clear()

    /** The bursts in the window at [nowMs], oldest first, and [extra] (the burst in progress: when, speed) if it's in it */
    fun samples(nowMs: Long, extra: Pair<Long, Double>? = null): List<Double> =
        (bursts + listOfNotNull(extra?.takeIf { it.second.isFinite() && it.second > 0.0 }))
            .filter { it.first <= nowMs && nowMs <= it.first + WINDOW_MS }.map { it.second }

    /** Their median, null when there are none */
    fun mbps(nowMs: Long, extra: Pair<Long, Double>? = null): Double? {
        val all = samples(nowMs, extra).sorted()
        if (all.isEmpty()) return null
        val mid = all.size / 2
        return if (all.size % 2 == 1) all[mid] else (all[mid - 1] + all[mid]) / 2.0
    }

    companion object {
        const val WINDOW_MS = 60_000L
        // (a burst lasts at least 500 ms, so the window never holds more than 120)
        const val MAX_BURSTS = 128
    }
}

/** REV 92: pure downgrade candidate selector (no Android dependencies, tested by VeraThroughputTest). */
internal data class VeraQualityChoice(
    val link: String,
    val label: String,
    val res: Int,
    val mbps: Double,
    val current: Boolean,
)

/**
 * The stream offered after stops: the first of [lighter] (the page's list, in the picker's order) that fits what was
 * measured on this [network], else the best row of the Quality menu ([choices]) that does. When nothing fits, the
 * lightest one still beats what stops now (SlowStartSpec.lean's stallOffer; the loading screen's: [VeraSlowStart.offer]).
 */
internal fun veraPickDowngrade(
    choices: List<VeraQualityChoice>,
    currentFileMbps: Double,
    measuredMbps: Double,
    network: String,
    lighter: List<VeraQualityChoice> = emptyList(),
): VeraQualityChoice? {
    val currentRes = choices.firstOrNull { it.current && it.res > 0 }?.res ?: Int.MAX_VALUE
    fun saves(c: VeraQualityChoice): Boolean {
        if (c.current || c.link.isEmpty()) return false
        val lowerRes = currentRes < Int.MAX_VALUE && c.res in 1 until currentRes
        val lowerRate = currentFileMbps > 0.0 && c.mbps > 0.0 && c.mbps <= currentFileMbps * 0.75
        val notHeavier = !(currentFileMbps > 0.0 && c.mbps > 0.0 && c.mbps > currentFileMbps * 0.85)
        return (lowerRes || lowerRate) && notHeavier
    }
    val copies = lighter.filter(::saves)
    val rows = choices.filter(::saves)
    val best = compareByDescending<VeraQualityChoice> { it.res }.thenByDescending { it.mbps }
    if (measuredMbps > 0.0) {
        VeraSlowStart.offer(copies, currentFileMbps, measuredMbps, network)?.let { return it }
        rows.filter { VeraSlowStart.fits(it.mbps, measuredMbps, network) }.minWithOrNull(best)?.let { return it }
        (copies + rows).filter { it.mbps > 0.0 }.minByOrNull { it.mbps }?.let { return it }
    }
    return rows.minWithOrNull(best) ?: copies.firstOrNull()
}

/** TV heap-aware Media3 target buffer size (no Android dependencies, tested by VeraThroughputTest). */
internal fun veraTvBufferBytes(lowRam: Boolean, heapBytes: Long): Int {
    val mib = 1024L * 1024L
    return minOf((heapBytes * 0.25).toLong(), if (lowRam) 64L * mib else 96L * mib).coerceAtLeast(32L * mib).toInt()
}

/** "4K", "1080p", or what the page calls it */
internal fun veraDowngradeTier(choice: VeraQualityChoice): String = when {
    choice.res >= 2160 -> "4K"
    choice.res > 0 -> "${choice.res}p"
    choice.label.isNotBlank() -> choice.label.substringBefore(" · ").trim()
    else -> "lighter quality"
}

private fun veraDowngradeRate(choice: VeraQualityChoice): String =
    if (choice.mbps >= 1.0) " (${kotlin.math.round(choice.mbps).toInt()} Mbit/s)" else ""

/** [sameResolution]: another copy in what plays already, only lighter */
internal fun veraDowngradeAction(choice: VeraQualityChoice, sameResolution: Boolean = false): String =
    "Switch to ${if (sameResolution) "a lighter " else ""}${veraDowngradeTier(choice)}${veraDowngradeRate(choice)}"

internal fun veraTvDowngradeToast(choice: VeraQualityChoice): String =
    "Slow connection · Open Quality to switch to ${veraDowngradeTier(choice)}${veraDowngradeRate(choice)}"

/**
 * What an offer says. [reason] NONE: one after stops, whose copy wasn't asked, so another may stand in for it.
 * [lightest]: it doesn't fit the connection either, but none is lighter. The loading screen puts "Switching to" before the label.
 */
internal fun veraOfferUi(
    choice: VeraQualityChoice,
    reason: VeraSlowStart.StartupReason,
    lightest: Boolean = false,
    sameRes: Boolean = false,
): SwitchOfferUi {
    val tier = veraDowngradeTier(choice)
    return SwitchOfferUi(
        choice = choice,
        headline = when {
            reason == VeraSlowStart.StartupReason.ZERO_BYTES -> "Taking a while"
            reason == VeraSlowStart.StartupReason.SLOW_SERVER -> "Slow source"
            lightest -> "Lightest available"
            else -> "Slow connection"
        },
        text = when {
            reason.source -> "Try another source"
            lightest -> "$tier${veraDowngradeRate(choice)}, may still pause"
            else -> veraDowngradeAction(choice, sameRes)
        },
        switchLabel = if (reason.source) "another source" else if (sameRes) "a lighter $tier" else tier,
        isSource = reason.source,
        fromStart = reason != VeraSlowStart.StartupReason.NONE,
        exact = reason != VeraSlowStart.StartupReason.NONE,
        reason = reason,
    )
}

/** (REV 143) The response header the stream client's network interceptor adds: its socket's network epoch */
internal const val CONN_EPOCH_HEADER = "X-Vera-Conn-Epoch"

/**
 * (REV 143) NetBudgetSpec.lean's `connEpoch`: the epoch a socket was made on. The candidate: this playback's own note
 * ([own], the epoch it began connecting in) or, for another client's socket, the epoch whose span holds its stamp's
 * start ([nets]: each epoch's start and handle, the first from always). Either way only when the stamp's network
 * handle is that epoch's (an own socket opened after Android's default network moved but before the playback heard of
 * it carries the new network's stamp and the old epoch); otherwise, or with no stamp or no handle, -1.
 */
internal fun veraConnEpoch(own: Int?, nets: List<Pair<Long, Long?>>, stamp: VeraHttp.VeraConnStamp?): Int {
    val h = stamp?.handle ?: return -1
    val e = own ?: (nets.count { it.first <= stamp.atNs } - 1)
    if (e < 0) return -1
    return if (nets.getOrNull(e)?.second == h) e else -1
}

/**
 * (REV 143) NetBudgetSpec.lean's `madeHere`: whether the socket a call acquired is the one it just connected. It
 * connected (TCP, and TLS if any: [connected]) and the acquired socket's TLS handshake is the very one it made ([tls],
 * [got], by identity: OkHttp's `Handshake.equals` compares contents); with no TLS, only a socket calls can't share
 * ([multiplexed] false): a call that raced another is handed a pooled multiplexed socket instead of its own.
 */
internal fun veraMadeHere(connected: Boolean, tls: Any?, got: Any?, multiplexed: Boolean): Boolean =
    connected && if (tls != null || got != null) tls != null && tls === got else !multiplexed

/** (REV 143) NetBudgetSpec.lean's `admits`: an open's bytes count when asked for and connected on the current network */
internal fun veraAdmits(epoch: Int, asked: Int, connected: Int): Boolean = asked == epoch && connected == epoch

/**
 * (REV 143) NetBudgetSpec.lean's `healthyOk`: no healthy write while the learner was told of a stall on this network
 * ([stallEpoch], -1 for none) less than 15 s of playing ([stallPlayedMs]) ago.
 */
internal fun veraHealthyOk(epoch: Int, playedMs: Long, stallEpoch: Int, stallPlayedMs: Long): Boolean =
    stallEpoch < 0 || stallEpoch != epoch || stallPlayedMs + 15_000L <= playedMs
