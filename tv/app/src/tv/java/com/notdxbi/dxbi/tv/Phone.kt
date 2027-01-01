package com.notdxbi.dxbi.tv

import android.app.ActivityManager
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import android.widget.FrameLayout
import androidx.appcompat.app.AlertDialog
import androidx.compose.ui.platform.ComposeView
import androidx.lifecycle.Lifecycle
import androidx.media3.common.PlaybackException
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.MediaSession
import coil3.ImageLoader
import coil3.SingletonImageLoader
import coil3.disk.DiskCache
import coil3.memory.MemoryCache
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import coil3.request.allowRgb565
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okio.Path.Companion.toOkioPath
import org.json.JSONObject
import java.io.File
import java.lang.ref.WeakReference
import com.notdxbi.dxbi.tv.diagnostics.VeraLab
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.phone.Engine
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLaunchIntro
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUpdatePrompt
import com.notdxbi.dxbi.tv.tvui.TvApp
import com.notdxbi.dxbi.tv.tvui.TvPageLoad
import com.notdxbi.dxbi.tv.tvui.focus.TvHost
import com.notdxbi.dxbi.tv.tvui.tvWeak
import com.notdxbi.dxbi.tv.playback.BorrowRules
import com.notdxbi.dxbi.tv.playback.BorrowedAudio
import com.notdxbi.dxbi.tv.playback.VeraNetSpeed
import com.notdxbi.dxbi.tv.playback.VeraPlayback
import com.notdxbi.dxbi.tv.playback.VeraPlayerPrefs

/**
 * dx.bi TV has none of the phone app's UI parts (they're src/mobile's); TV playback hooks join through [TvPlayerHooks].
 * With BuildConfig.NATIVE_TV it has native screens of its own ([TvApp]) over the page, as the phone does.
 */
object Phone {

    /** The screens' way into the page (null while the page is what shows) */
    private var engine: Engine? = null
    private var page: TvPageLoad? = null
    /** The account of the screens ([TvApp] puts it here): the player over them asks it who watches. Null on the web TV app. */
    @Volatile
    internal var stremio: Stremio? = null

    /** What the remote's keys go to while the native screens are up ([TvApp] puts it here) */
    internal var remote: TvHost? = null
    private var screenRoot: WeakReference<FrameLayout>? = null
    private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var screensInit = false

    fun initApp(context: Context) {
        if (BuildConfig.NATIVE_TV) initScreens(context.applicationContext)
        kotlin.concurrent.thread(name = "vera-codec-warm", isDaemon = true) {
            runCatching { android.media.MediaCodecList(android.media.MediaCodecList.REGULAR_CODECS).codecInfos }
        }
    }

    /** What the native screens need before the first one draws: the shared network client, pictures, the saved account */
    private fun initScreens(app: Context) {
        if (screensInit) return
        screensInit = true
        VeraHttp.init(app)
        SingletonImageLoader.setSafe { ctx ->
            ImageLoader.Builder(ctx)
                .components { add(OkHttpNetworkFetcherFactory(callFactory = { VeraHttp.imageClient })) }
                .memoryCache { MemoryCache.Builder().maxSizeBytes(pictureMemory(ctx)).build() }
                .diskCache { DiskCache.Builder().directory(File(ctx.cacheDir, "coil_cache").toOkioPath()).maxSizeBytes(150L * 1024 * 1024).build() }
                .allowRgb565(true)
                .build()
        }
        appScope.launch { runCatching { Stremio.warmStartup(app) } }
    }

    /** Pictures kept in memory: less on the many TVs with 1.5 to 2 GB, where Android takes the page's memory back first */
    internal fun pictureMemory(context: Context): Long {
        val heap = Runtime.getRuntime().maxMemory()
        return if (tvWeak(context)) minOf(40L * 1024 * 1024, heap / 8) else minOf(80L * 1024 * 1024, heap / 6)
    }

    fun attach(activity: MainActivity, root: FrameLayout, js: (String) -> Unit) {
        if (!BuildConfig.NATIVE_TV) return
        initApp(activity)
        screenRoot = WeakReference(root)
        val engine = Engine(VeraLab.page ?: js).also { engine = it }
        val page = TvPageLoad(activity::reloadPage).also { page = it }
        // (as on the phone: the launch film's first picture is the splash's own, and it's claimed before a screen draws)
        if (VeraLaunchIntro.claim() && Build.VERSION.SDK_INT >= 31) {
            VeraLaunchIntro.splashHandedOver()
            activity.splashScreen.setOnExitAnimationListener { it.remove(); VeraLaunchIntro.splashGone() }
        }
        val screens = ComposeView(activity).apply { setContent { TvApp(engine, page) } }
        root.addView(screens, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
    }

    /** True when the native screens used the key. Without them every key is the page's. */
    fun key(event: KeyEvent): Boolean = remote?.key(event) == true

    /** Native screens are over the page; without them the page is what shows */
    fun nativeScreens() = engine != null

    fun pageScript(context: Context): String =
        if (BuildConfig.NATIVE_TV) "\n" + context.assets.open("dxbi-engine.js").bufferedReader().use { it.readText() } else ""

    fun pageMessage(json: String) {
        engine?.onMessage(json)
    }

    fun pageGone() {
        engine?.onMessage("""{"type":"gone"}""")
    }

    /** The TV leaves every request of the page to the page (the lab build has none) */
    fun intercept(request: android.webkit.WebResourceRequest): android.webkit.WebResourceResponse? = VeraLab.blank()

    fun pageFailed() {
        page?.failed()
    }

    fun detach(activity: MainActivity) {
        // (a screen being rebuilt attaches the new one before the old one is gone)
        val root = screenRoot?.get()
        if (root?.context !== activity) return
        (root.getChildAt(0) as? MainActivity.VeraWebView)?.coveredForAccessibility = false
        pageGone()
        screenRoot = null
        engine = null
        page = null
    }

    fun addonLink(link: android.net.Uri) = false
    fun netBudget(context: Context): String = VeraNetSpeed.budgetJson(context)
    fun play(activity: MainActivity, json: String) = false
    fun preparePlayback(json: String) = Unit
    fun refuseSavedPlayback(token: Int, refusal: com.notdxbi.dxbi.tv.phone.VeraPlayAnswer.Launch.Refused): Boolean = false
    fun reportSavedPlayback(activity: MainActivity, json: String) = false
    @UnstableApi
    fun player(host: PlayerHost, stream: JSONObject): PlayerHooks? = TvPlayerHooks(host, stream)
    fun awaitElsewhere(activity: PlayerActivity, json: String) = Unit
    /** No native phone player here, so no native skip lookup: dxbi-tv.js asks the plugin for skip times */
    fun nativeSkips(context: Context) = false
    fun install(activity: MainActivity, apk: File, targetVersion: String? = null) = false
    internal fun offerUpdate(activity: MainActivity, current: String, latest: Updates.Latest) = false
    internal fun updatePhase(phase: Updates.Phase) = Unit
    internal fun setInstallResumed(resumed: Boolean) = Unit
    internal fun reopenUpdate() = false
    internal fun setAvailableUpdate(version: String?) {
        VeraUpdatePrompt.setAvailableVersion(version)
    }
    internal fun showJustUpdated(activity: MainActivity, version: String) {
        activity.runOnUiThread {
            android.widget.Toast.makeText(activity, "Updated to Vera $version", android.widget.Toast.LENGTH_LONG).show()
        }
    }

    private const val PAGE_CHECK_MS = 1_000L

    /**
     * This version's notes in a dialog, once Home is up: the page is asked every second, and two free answers in a row
     * leave Who's watching the time to open after the intro. [onScreen] runs as the dialog shows.
     */
    internal fun showWhatsNew(activity: MainActivity, version: String, notes: String, onScreen: () -> Unit): Boolean {
        // (native screens cover the page, so it never answers that it's free: the notes stay due until they have a sheet)
        if (nativeScreens()) return false
        val main = Handler(Looper.getMainLooper())
        fun check(wasFree: Boolean) {
            if (activity.isFinishing || activity.isDestroyed) return
            activity.pageFree { free ->
                // without window focus another app, the player or a dialog is on top
                val nowFree = free && activity.hasWindowFocus()
                if (nowFree && wasFree) {
                    val dialog = AlertDialog.Builder(activity)
                        .setTitle("What's new in Vera $version")
                        .setMessage(Updates.formatTvNotes(notes, maxBullets = 15, maxChars = 1800))
                        .setPositiveButton("OK", null)
                        .show()
                    dialog.getButton(AlertDialog.BUTTON_POSITIVE)?.requestFocus()
                    onScreen()
                } else {
                    main.postDelayed({ check(nowFree) }, PAGE_CHECK_MS)
                }
            }
        }
        main.postDelayed({ check(wasFree = false) }, PAGE_CHECK_MS)
        return true
    }

    internal fun cancelUpdatedNotification(context: Context) = Unit
    internal fun onUpdateInstalledRelaunch(context: Context, targetVersion: String) = Unit
    internal fun isInstallSessionAlive(context: Context, sessionId: Int) = false
    internal fun abandonInstallSession(context: Context, sessionId: Int) = Unit
    internal fun launchDeferredInstallConfirm(activity: MainActivity, sessionId: Int) = false
    internal fun updateNotice(activity: MainActivity, text: String) {
        if (engine != null) VeraNotice.say(activity, text)
        else android.widget.Toast.makeText(activity, text, android.widget.Toast.LENGTH_LONG).show()
    }
    fun offerOtherApp(activity: android.app.Activity, stream: JSONObject, reason: String, close: (openedElsewhere: Boolean) -> Unit) = false
}

@UnstableApi
private class TvPlayerHooks(private val host: PlayerHost, stream: JSONObject) : PlayerHooks {
    private val veraPlayback by lazy { VeraPlayback(host, stream, saved = false, tv = true) }
    private val prefs by lazy { VeraPlayerPrefs(host.activity, stream.optString("viewer"), stream.optString("veraTitle").ifEmpty { stream.optString("metaId") }) }
    private val borrowLimits by lazy {
        val heap = Runtime.getRuntime().maxMemory()
        val lowRam = host.activity.getSystemService(ActivityManager::class.java)?.isLowRamDevice != false
        BorrowRules.tvLimits(tvWeak(host.activity), heap, BorrowRules.tvHeld(lowRam, heap, Phone.pictureMemory(host.activity)))
    }
    /** Languages the video doesn't have, from another copy: only over native screens, whose page knows the copies */
    private val borrowedAudio: BorrowedAudio by lazy {
        BorrowedAudio(
            host, stream, prefs, listener = null,
            possible = veraPlayback.streaming && borrowLimits.room,
            onWait = veraPlayback::reloading,
            limits = borrowLimits,
            lineBps = veraPlayback::lineBps,
            filmBps = veraPlayback::filmBps,
            mobileData = veraPlayback::isMobileData,
        )
    }
    private var session: MediaSession? = null
    // (the TV's picture at the film's own frame rate)
    private val film = com.notdxbi.dxbi.tv.playback.VeraFilmDisplay(host.activity, { host.playerView.findViewById(androidx.media3.ui.R.id.exo_shutter) }, stream.optBoolean("veraMatchRate"))
    private var wasAway = false

    override val frameTime get() = film.frameTime
    override fun held(renderer: androidx.media3.exoplayer.Renderer) = film.held(renderer)
    override val borrowed: BorrowedAudio? get() = if (BuildConfig.NATIVE_TV) borrowedAudio else null
    override val heard: String? get() = if (BuildConfig.NATIVE_TV) borrowedAudio.heard else null
    override fun sources(own: androidx.media3.exoplayer.source.MediaSource.Factory): androidx.media3.exoplayer.source.MediaSource.Factory =
        if (BuildConfig.NATIVE_TV) borrowedAudio.sources(own) else own
    override fun standbyFormat(id: String) = if (BuildConfig.NATIVE_TV) borrowedAudio.slotFormat(id) else null
    override fun dataSource(online: DataSource.Factory): DataSource.Factory = veraPlayback.dataSource(online)
    override fun started(exo: ExoPlayer, controls: Controls) {
        veraPlayback.started(exo)
        if (BuildConfig.NATIVE_TV) borrowedAudio.start(exo)
        film.started(exo)
        if (host.activity.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) {
            // (left and back again before there was a player)
            filmBack()
            ensureSession(exo)
        }
    }

    private fun filmBack() {
        if (wasAway) film.back()
        wasAway = false
    }

    override fun onActivityStart(exo: ExoPlayer) {
        filmBack()
        ensureSession(exo)
    }

    override fun onActivityStop() {
        wasAway = true
        film.leave()
        session?.release()
        session = null
    }

    private fun ensureSession(exo: ExoPlayer) {
        if (session != null) return
        // Media Play/Pause buttons on TV remotes and Bluetooth controllers reach Vera instead of another app.
        // Unique id per instance: Up Next opens the next player before this one releases.
        session = MediaSession.Builder(host.activity, exo)
            .setId("dxbi-player-${System.identityHashCode(this)}-${System.nanoTime()}")
            .build()
    }
    override fun subtitleId(source: String, index: Int): String = "$source:$index"
    override fun http(builder: OkHttpClient.Builder): OkHttpClient = veraPlayback.http(builder)
    override fun player(builder: ExoPlayer.Builder, sources: DefaultMediaSourceFactory) = veraPlayback.player(builder, sources)
    override fun failed(error: PlaybackException, close: (PlaybackException) -> Unit): Boolean = borrowed?.failed(error) == true || veraPlayback.failed(error, close)
    override fun failureStats(): Map<String, Any>? = veraPlayback.withFailure()
    override fun bandwidthFailed(): Boolean = veraPlayback.gaveUpOnBandwidth()
    override fun standIn(durationMs: Long): Throwable? = veraPlayback.standIn(durationMs)
    override val filmPlaceMs: Long? get() = veraPlayback.filmPlaceMs
    override fun closing(positionMs: Long, durationMs: Long) = veraPlayback.closing(positionMs, durationMs)
    override fun reloading() = veraPlayback.reloading()
    override val waiting: Boolean get() = veraPlayback.waiting
    override fun release() {
        film.release()
        if (BuildConfig.NATIVE_TV) borrowedAudio.release()
        veraPlayback.release()
        session?.release()
        session = null
    }
}
