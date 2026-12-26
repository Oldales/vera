package com.notdxbi.dxbi.tv

import android.app.PendingIntent
import android.app.UiModeManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.os.Build
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.ui.platform.ComposeView
import androidx.media3.common.util.UnstableApi
import coil3.ImageLoader
import coil3.SingletonImageLoader
import coil3.disk.DiskCache
import coil3.memory.MemoryCache
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import coil3.request.transitionFactory
import com.notdxbi.dxbi.tv.phone.Engine
import com.notdxbi.dxbi.tv.phone.PhoneApp
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUpdatePrompt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import okio.Path.Companion.toOkioPath
import org.json.JSONObject
import java.io.File
import com.notdxbi.dxbi.tv.diagnostics.VeraCrashLog
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.diagnostics.VeraLab
import com.notdxbi.dxbi.tv.playback.CastMediaSpec
import com.notdxbi.dxbi.tv.playback.FallbackCoverPort
import com.notdxbi.dxbi.tv.playback.NoOpFallbackCoverPort
import com.notdxbi.dxbi.tv.playback.VeraNetSpeed
import com.notdxbi.dxbi.tv.playback.VeraPlayTiming

/**
 * dx.bi for phones, joined to dx.bi TV's code (see PhoneHooks.kt): native screens over the page,
 * which keeps doing Stremio's work underneath (laid out and running, just covered), and where a
 * stream goes when it's played. On a TV the phone app is just dx.bi TV.
 */
object Phone {

    /** The screens' way into the page (null on a TV) */
    private var engine: Engine? = null
    private var screenRoot: java.lang.ref.WeakReference<FrameLayout>? = null
    private var external: ActivityResultLauncher<Intent>? = null
    private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    @Volatile private var appInit = false

    fun initApp(context: Context) {
        if (appInit) return
        appInit = true
        val app = context.applicationContext
        if (!isPhone(app)) return
        VeraHttp.init(app)
        SingletonImageLoader.setSafe { ctx ->
            val am = ctx.getSystemService(android.app.ActivityManager::class.java)
            // (pictures keep their full colours, 32 bits a pixel: 16-bit ones showed bands in dark skies and fades.
            // Twice the room for them, so as many stay ready as before)
            val maxMemBytes = if (am?.isLowRamDevice == true) minOf(96L * 1024 * 1024, Runtime.getRuntime().maxMemory() / 6)
            else minOf(192L * 1024 * 1024, Runtime.getRuntime().maxMemory() / 3)
            val decodeConcurrency = if (am?.isLowRamDevice == true) 2 else (Runtime.getRuntime().availableProcessors() - 1).coerceIn(2, 4)
            ImageLoader.Builder(ctx)
                .components { add(OkHttpNetworkFetcherFactory(callFactory = { VeraHttp.imageClient })) }
                .decoderCoroutineContext(Dispatchers.Default.limitedParallelism(decodeConcurrency))
                .memoryCache { MemoryCache.Builder().maxSizeBytes(maxMemBytes).build() }
                .diskCache { DiskCache.Builder().directory(File(ctx.cacheDir, "coil_cache").toOkioPath()).maxSizeBytes(500L * 1024 * 1024).build() }
                // Vera: pictures from memory or disk cache display immediately (0 ms); network loads fade in (180 ms),
                // disabled under reduced motion.
                .transitionFactory(object : coil3.transition.Transition.Factory {
                    private val fade = coil3.transition.CrossfadeTransition.Factory(180)
                    override fun create(target: coil3.transition.TransitionTarget, result: coil3.request.ImageResult) =
                        if (com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm.isOn(ctx) ||
                            (result is coil3.request.SuccessResult && result.dataSource != coil3.decode.DataSource.NETWORK)
                        ) {
                            coil3.transition.Transition.Factory.NONE.create(target, result)
                        } else {
                            fade.create(target, result)
                        }
                })
                .build()
        }
        // (warm Downloads, SharedPreferences & MediaCodecList off the main thread so cold launch and first playback start fast)
        appScope.launch { runCatching { com.notdxbi.dxbi.tv.phone.Stremio.warmStartup(app) } }
        appScope.launch { runCatching { Downloads.warm(app) } }
        appScope.launch { runCatching { android.media.MediaCodecList(android.media.MediaCodecList.REGULAR_CODECS).codecInfos } }
    }

    /** A phone or tablet rather than a TV */
    fun isPhone(context: Context): Boolean {
        val ui = context.getSystemService(Context.UI_MODE_SERVICE) as UiModeManager
        return ui.currentModeType != Configuration.UI_MODE_TYPE_TELEVISION &&
            !context.packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK)
    }

    fun attach(activity: MainActivity, root: FrameLayout, js: (String) -> Unit) {
        clearWindow()
        engine = null
        if (!isPhone(activity)) return
        initApp(activity)
        screenRoot = java.lang.ref.WeakReference(root)
        PlaybackBus.fallbackCover = fallbackCoverPort
        com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting.onCancel = { tok -> PlaybackBus.onFallbackCoverCancelled(tok) }
        // Another app playing a stream (VLC, mpv, MX Player…): it says where it got to when it closes
        ExternalPlayer.attach(activity)
        external = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { ExternalPlayer.finished(it.data) }
        val engine = Engine(VeraLab.page ?: js).also { engine = it }
        // (where it draws nothing, touches reach the page: how the page shows through when it's needed)
        // Vera: the launch intro's first frame is the splash's own pose, so the splash goes in one step rather than
        // through the system's cross-fade (both half-transparent: the mascot dimmed and came back); the intro's
        // clock starts once it's off
        // (claimed here, before the first screen composes, so Home and the picker are held from its first frame)
        val intro = com.notdxbi.dxbi.tv.phone.ui.shared.VeraLaunchIntro
        if (intro.claim() && Build.VERSION.SDK_INT >= 31) {
            intro.splashHandedOver()
            activity.splashScreen.setOnExitAnimationListener { it.remove(); intro.splashGone() }
        }
        val screens = ComposeView(activity).apply { setContent { PhoneApp(engine) } }
        root.addView(screens, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        // Vera: the page is never shown on a phone, so screen readers don't find it under the screens (UX audit #17)
        (root.getChildAt(0) as? MainActivity.VeraWebView)?.coveredForAccessibility = true
    }

    fun detach(activity: MainActivity) {
        Cast.detach(activity)
        val root = screenRoot?.get()
        if (root?.context !== activity) return
        // (the screens leave: the page is what's left, and is read again)
        (root.getChildAt(0) as? MainActivity.VeraWebView)?.coveredForAccessibility = false
        pageGone()
        clearWindow()
        engine = null
    }

    private fun clearWindow() {
        screenRoot = null
        external = null
        if (PlaybackBus.fallbackCover === fallbackCoverPort) PlaybackBus.fallbackCover = NoOpFallbackCoverPort
        val starting = com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting
        starting.onCancel = null
        if (starting.text.value != null) starting.cancel()
    }

    /**
     * Vera: a stremio:// addon link, on a phone: the native Addons screen offers to install it (the page is never
     * shown there). False on a TV (no screens): the page's own Addons screen opens it.
     */
    fun addonLink(link: android.net.Uri): Boolean {
        if (engine == null) return false
        com.notdxbi.dxbi.tv.phone.VeraAddonLink.offer(link.toString())
        return true
    }

    /** An addon's stream answer the page asks for, kept for ten minutes (VeraStreamsAhead); null leaves it to the page */
    fun intercept(request: android.webkit.WebResourceRequest): android.webkit.WebResourceResponse? =
        if (engine == null) null else VeraLab.blank() ?: com.notdxbi.dxbi.tv.phone.net.VeraStreamsAhead.intercept(request)

    /** The phone's own screens are over the page (not on a TV or other device without them) */
    fun nativeScreens() = engine != null

    /** Keys are Compose's own business here (the TV's screens read the remote themselves) */
    fun key(event: android.view.KeyEvent) = false

    internal fun offerUpdate(activity: MainActivity, current: String, latest: Updates.Latest): Boolean {
        if (engine == null) return false
        com.notdxbi.dxbi.tv.phone.ui.shared.VeraUpdatePrompt.show(
            currentVersion = current,
            latestVersion = latest.version,
            sizeBytes = latest.size,
            notes = latest.notes,
            releasePageUrl = latest.releasePageUrl,
        )
        return true
    }

    internal fun updatePhase(phase: Updates.Phase) {
        com.notdxbi.dxbi.tv.phone.ui.shared.VeraUpdatePrompt.updatePhase(phase)
    }

    internal fun setInstallResumed(resumed: Boolean) {
        com.notdxbi.dxbi.tv.phone.ui.shared.VeraUpdatePrompt.setInstallResumed(resumed)
    }

    internal fun reopenUpdate(): Boolean {
        if (engine == null) return false
        return com.notdxbi.dxbi.tv.phone.ui.shared.VeraUpdatePrompt.reopen()
    }

    internal fun updateNotice(activity: MainActivity, text: String) {
        if (engine != null) com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice.say(activity, text)
        else Toast.makeText(activity, text, Toast.LENGTH_LONG).show()
    }

    internal fun setAvailableUpdate(version: String?) {
        com.notdxbi.dxbi.tv.phone.ui.shared.VeraUpdatePrompt.setAvailableVersion(version)
    }

    internal fun showJustUpdated(activity: MainActivity, version: String) {
        if (engine != null) {
            com.notdxbi.dxbi.tv.phone.ui.shared.VeraUpdatePrompt.setJustUpdated(version)
        } else {
            activity.runOnUiThread {
                Toast.makeText(activity, "Updated to Vera $version", Toast.LENGTH_LONG).show()
            }
        }
    }

    /** Queues this version's notes for the What's new sheet; false when there are no native screens to show it on */
    internal fun showWhatsNew(activity: MainActivity, version: String, notes: String, onScreen: () -> Unit): Boolean {
        if (engine == null) return false
        VeraUpdatePrompt.showWhatsNew(VeraUpdatePrompt.WhatsNew(version, notes, onScreen))
        return true
    }

    private const val UPDATE_CHANNEL_ID = "vera_updates"
    private const val UPDATE_NOTIFICATION_ID = 4201

    internal fun hasPostNotificationsPermission(context: Context): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            androidx.core.content.ContextCompat.checkSelfPermission(
                context,
                android.Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED

    internal fun canPostUpdateNotifications(context: Context): Boolean {
        if (!hasPostNotificationsPermission(context)) return false
        if (!androidx.core.app.NotificationManagerCompat.from(context).areNotificationsEnabled()) return false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? android.app.NotificationManager
            val ch = nm?.getNotificationChannel(UPDATE_CHANNEL_ID)
            if (ch != null && ch.importance == android.app.NotificationManager.IMPORTANCE_NONE) return false
        }
        return true
    }

    internal fun cancelUpdatedNotification(context: Context) {
        runCatching {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? android.app.NotificationManager
            nm?.cancel(UPDATE_NOTIFICATION_ID)
        }
    }

    /**
     * Runs in the freshly started process after Android finishes replacing Vera's APK.
     * Posts a high-importance tap-to-open notification when permitted (the reliable Android 13–15
     * handoff under Background Activity Launch restrictions), and attempts a best-effort direct
     * relaunch of the active launcher alias (MainActivity cancels the notification if relaunch succeeds).
     */
    internal fun onUpdateInstalledRelaunch(context: Context, targetVersion: String) {
        val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        } ?: Intent(context, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        }
        runCatching {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? android.app.NotificationManager
            if (nm != null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    val channel = android.app.NotificationChannel(
                        UPDATE_CHANNEL_ID,
                        "App updates",
                        android.app.NotificationManager.IMPORTANCE_HIGH,
                    ).apply {
                        description = "Confirms when a Vera update finishes installing"
                    }
                    nm.createNotificationChannel(channel)
                }
                if (canPostUpdateNotifications(context)) {
                    val pi = PendingIntent.getActivity(
                        context,
                        UPDATE_NOTIFICATION_ID,
                        launch,
                        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                    )
                    val notification = androidx.core.app.NotificationCompat.Builder(context, UPDATE_CHANNEL_ID)
                        .setSmallIcon(R.drawable.ic_launcher_monochrome)
                        .setContentTitle("Vera updated")
                        .setContentText("Vera $targetVersion is ready. Tap to open.")
                        .setAutoCancel(true)
                        .setPriority(androidx.core.app.NotificationCompat.PRIORITY_HIGH)
                        .setCategory(androidx.core.app.NotificationCompat.CATEGORY_STATUS)
                        .setContentIntent(pi)
                        .build()
                    nm.notify(UPDATE_NOTIFICATION_ID, notification)
                }
            }
        }
        runCatching { context.startActivity(launch) }
    }

    internal const val EXTRA_VERA_SESSION_ID = "vera.update.sessionId"
    private val installLock = Any()
    private var activeSessionCallback: Pair<Int, PackageInstaller.SessionCallback>? = null
    private var pendingConfirm: Pair<Int, Intent>? = null
    private val mainHandler by lazy { android.os.Handler(android.os.Looper.getMainLooper()) }

    internal fun foregroundActivity(): MainActivity? =
        (screenRoot?.get()?.context as? MainActivity)?.takeIf {
            !it.isFinishing && it.lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED)
        }

    internal fun isInstallSessionAlive(context: Context, sessionId: Int): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return false
        return runCatching {
            context.packageManager.packageInstaller.getSessionInfo(sessionId) != null
        }.getOrDefault(false)
    }

    internal fun abandonInstallSession(context: Context, sessionId: Int) {
        clearSessionHooks(context, sessionId)
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
        runCatching {
            context.packageManager.packageInstaller.abandonSession(sessionId)
        }
    }

    internal fun storeDeferredInstallConfirm(sessionId: Int, confirm: Intent) = synchronized(installLock) {
        pendingConfirm = sessionId to confirm
    }

    internal fun launchDeferredInstallConfirm(activity: MainActivity, sessionId: Int): Boolean {
        val intent = synchronized(installLock) {
            val stored = pendingConfirm
            if (stored != null && stored.first == sessionId) {
                pendingConfirm = null
                stored.second
            } else {
                null
            }
        } ?: return false
        return try {
            activity.startActivity(intent)
            true
        } catch (e: Exception) {
            VeraCrashLog.record(activity, "update", "installConfirm", e.javaClass.simpleName)
            false
        }
    }

    internal fun clearSessionHooks(context: Context, sessionId: Int? = null) {
        val toUnregister: PackageInstaller.SessionCallback?
        synchronized(installLock) {
            if (sessionId == null || pendingConfirm?.first == sessionId) {
                pendingConfirm = null
            }
            val current = activeSessionCallback
            if (current != null && (sessionId == null || current.first == sessionId)) {
                toUnregister = current.second
                activeSessionCallback = null
            } else {
                toUnregister = null
            }
        }
        if (toUnregister != null) {
            runCatching {
                context.applicationContext.packageManager.packageInstaller.unregisterSessionCallback(toUnregister)
            }
        }
    }

    /** dxbi-engine.js, run in the page after dxbi-tv.js (only when the screens are there) */
    fun pageScript(context: Context): String =
        if (engine == null) "" else "\n" + context.assets.open("dxbi-engine.js").bufferedReader().use { it.readText() }

    fun pageMessage(json: String) {
        engine?.onMessage(json)
    }

    fun pageGone() {
        engine?.onMessage("""{"type":"gone"}""")
    }

    fun pageFailed() = Unit

    /** Vera (REV 92): current transport's learned safe bitrate budget JSON, or "{}" when unmeasured */
    fun netBudget(context: Context): String = VeraNetSpeed.budgetJson(context)

    /** Finish any PiP playback only after the page has supplied the replacement. */
    fun preparePlayback(json: String) {
        val stream = JSONObject(json)
        val target = stream.optString("veraTarget")
        if (target == PlayTarget.Cast.name || target == PlayTarget.External.name) {
            PlaybackBus.player?.veraHandOver(stream.optBoolean("torrent"))
        }
        // (one playback at a time: what the TV plays makes room, but not for one the TV can't play, and not for a download,
        // which plays nothing)
        val refused = target == PlayTarget.Cast.name && CastMediaSpec.refusalReason(stream) != null
        if (target != PlayTarget.Download.name && !refused) Cast.makeRoom(stream.optString("playbackId"), stream.optInt("nextToken"))
    }

    internal enum class PlayDecision { BuiltIn, External, Cast, Download, BlockedDownload }

    internal fun resolvePlayDecision(requested: String?, isKids: Boolean): PlayDecision {
        val target = PlayTarget.entries.firstOrNull { it.name == requested } ?: PlayTarget.Player
        if (isKids && target == PlayTarget.External) return PlayDecision.BuiltIn
        if (isKids && target == PlayTarget.Download) return PlayDecision.BlockedDownload
        return when (target) {
            PlayTarget.Player -> PlayDecision.BuiltIn
            PlayTarget.External -> PlayDecision.External
            PlayTarget.Cast -> PlayDecision.Cast
            PlayTarget.Download -> PlayDecision.Download
        }
    }

    /** A stream the page handed over, when it isn't for dx.bi's player: true when it's been dealt with */
    fun play(activity: MainActivity, json: String): Boolean {
        val obj = JSONObject(json)
        val decision = resolvePlayDecision(obj.optString("veraTarget"), isKidsViewer(activity))
        // (Vera, REV 104: a cast, another app or a download isn't timed)
        if (decision != PlayDecision.BuiltIn) VeraPlayTiming.untimed()
        when (decision) {
            PlayDecision.BuiltIn -> return false
            PlayDecision.BlockedDownload -> {
                PlaybackBus.closed(0, 0, ended = false, error = null, playbackId = obj.optString("playbackId"))
            }
            PlayDecision.External -> {
                // (another app doesn't say whether the link still played: the next look at the streams asks again)
                com.notdxbi.dxbi.tv.phone.net.VeraStreamsAhead.clear()
                val launcher = external
                if (launcher != null) ExternalPlayer.open(activity, json, launcher)
                else PlaybackBus.closed(0, 0, ended = false, error = null, playbackId = obj.optString("playbackId"))
            }
            PlayDecision.Cast -> Cast.play(activity, json)
            PlayDecision.Download -> {
                Downloads.add(activity, json)
                // nothing plays: the page goes back to where it was
                PlaybackBus.closed(0, 0, ended = false, error = null)
            }
        }
        return true
    }

    fun refuseSavedPlayback(token: Int, refusal: com.notdxbi.dxbi.tv.phone.VeraPlayAnswer.Launch.Refused): Boolean =
        com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved.pageRefused(token, refusal)

    fun reportSavedPlayback(activity: MainActivity, json: String): Boolean =
        com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved.report(json) { pid ->
            activity.js("window.__dxbiTv?.discardSavedReplay?.(${JSONObject.quote(pid)})")
        }

    internal fun isKidsViewer(context: Context): Boolean {
        val viewer = com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved.stremio?.viewer?.value
            ?: com.notdxbi.dxbi.tv.phone.ui.settings.VeraMe.me.value
        return viewer?.kids ?: com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved.lastKids(context)
    }

    /**
     * dx.bi's player couldn't open or decode [stream]: other players (VLC, mpv, MX Player) bring their
     * own decoders and often can, so it's offered before giving up. [close] once the viewer chose,
     * told whether it went to another app. False when there's no address to hand on.
     */
    fun offerOtherApp(activity: android.app.Activity, stream: JSONObject, reason: String, close: (openedElsewhere: Boolean) -> Unit): Boolean {
        if (isKidsViewer(activity)) return false
        // Vera: a download plays here only (the player's Open in another app says so too); its place is kept on the phone
        val veraUrl = stream.optString("url")
        if (stream.optString("offline").isNotEmpty() || (veraUrl.isNotEmpty() && Downloads.items.value.any { it.done && it.stream.optString("url") == veraUrl })) return false
        val chooser = ExternalPlayer.chooser(stream) ?: return false
        if (activity.isFinishing) return false
        android.app.AlertDialog.Builder(activity, android.R.style.Theme_DeviceDefault_Dialog_Alert)
            .setTitle("This stream didn't play here")
            .setMessage("Vera's player stopped: $reason.\n\nAnother video app (VLC, mpv or MX Player) may play it.")
            .setPositiveButton("Open in another app") { _, _ ->
                try {
                    activity.startActivity(chooser)
                    VeraCrashLog.record(activity, "player", "chooser")
                    close(true)
                } catch (_: Exception) {
                    ExternalPlayer.noApp(activity)
                    close(false)
                }
            }
            .setNegativeButton("Pick another stream") { _, _ -> close(false) }
            .setOnCancelListener { close(false) }
            .show()
        VeraCrashLog.record(activity, "player", "offered")
        return true
    }

    @UnstableApi
    fun player(host: PlayerHost, stream: JSONObject): PlayerHooks? =
        if (isPhone(host.activity)) PhonePlayer(host, stream) else null

    /**
     * A player made again after Android closed Vera while its video played on in another app: where that app got to is
     * kept for the page, which has to start again too
     */
    fun awaitElsewhere(activity: PlayerActivity, json: String) {
        ExternalPlayer.launcher(activity) { ExternalPlayer.closedAfterRestart(json, it) }
    }

    /** PhonePlayer looks up skip times itself (VeraNet's skip client): true exactly where [player] makes one */
    fun nativeSkips(context: Context) = isPhone(context)

    /** Narrow [FallbackCoverPort] wrapping [VeraStarting] and [VeraSaved.pageFailed] for the unified coordinator. */
    private val fallbackCoverPort = object : FallbackCoverPort {
        override fun showCover(token: Int, label: String, instant: Boolean): Boolean {
            if (engine == null) return false
            val starting = com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting
            starting.begin(label, instant = instant, requestToken = token)
            if (instant) screenRoot?.get()?.let { starting.shieldUntilDraw(it) }
            return true
        }

        override fun ownsCover(token: Int): Boolean =
            com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting.isCurrent(token)

        override fun dismissCover(token: Int, snap: Boolean) {
            val starting = com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting
            if (!starting.isCurrent(token)) return
            if (!snap && com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved.pageFailed(token)) return
            if (snap) starting.snapEnd() else starting.end()
        }

        override fun cancelCurrent(): Boolean {
            val starting = com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting
            if (!starting.isCurrent(starting.token)) return false
            starting.cancel()
            return true
        }
    }

    /** Dismisses the phone cover only if it still belongs to this request (used by mobile Stremio / Downloads). */
    fun clearStartingNext(nextToken: Int) = PlaybackBus.dismissCover(nextToken, snap = false)

    /**
     * Installs a downloaded update through Android's package installer: from Android 12, once dx.bi
     * installed the copy it's replacing (every update after the first), it installs without asking,
     * and dx.bi closes to restart as the new version. Otherwise Android asks first (UpdateReceiver
     * brings that up). False: older Androids, which get the installer screen instead.
     */
    fun install(activity: MainActivity, apk: File, targetVersion: String? = null): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return false
        var createdId: Int? = null
        return try {
            val app = activity.applicationContext
            val installer = app.packageManager.packageInstaller
            val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
                setAppPackageName(activity.packageName)
                setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
            }
            val id = installer.createSession(params)
            createdId = id
            installer.openSession(id).use { session ->
                session.openWrite("dxbi.apk", 0, apk.length()).use { out ->
                    apk.inputStream().use { it.copyTo(out) }
                    session.fsync(out)
                }
                val receiverIntent = Intent(activity, UpdateReceiver::class.java)
                    .putExtra(EXTRA_VERA_SESSION_ID, id)
                val done = PendingIntent.getBroadcast(
                    activity, id, receiverIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE,
                )
                clearSessionHooks(app)
                val callback = object : PackageInstaller.SessionCallback() {
                    override fun onCreated(sessionId: Int) = Unit
                    override fun onBadgingChanged(sessionId: Int) = Unit
                    override fun onActiveChanged(sessionId: Int, active: Boolean) = Unit
                    override fun onProgressChanged(sessionId: Int, progress: Float) = Unit
                    override fun onFinished(sessionId: Int, success: Boolean) {
                        if (sessionId != id) return
                        clearSessionHooks(app, id)
                        if (success) {
                            Updates.onInstallCallbackFinished(id, success = true)
                        } else {
                            // Give UpdateReceiver a brief window to deliver the specific status code/message first.
                            mainHandler.postDelayed({ Updates.onInstallCallbackFinished(id, success = false) }, 500L)
                        }
                    }
                }
                synchronized(installLock) { activeSessionCallback = id to callback }
                runCatching { installer.registerSessionCallback(callback, mainHandler) }
                // Track the session and persist the target version synchronously before commit() so a fast
                // replacement killing this process still triggers post-update relaunch and confirmation.
                Updates.onInstallSessionCommitted(id)
                targetVersion?.takeIf { it.isNotBlank() }?.let { Updates.recordPendingUpdate(app, id, it) }
                if (!com.notdxbi.dxbi.tv.phone.ui.shared.VeraUpdatePrompt.isShowingInstalling()) {
                    val installingMsg = if (canPostUpdateNotifications(activity)) {
                        "Vera will close to install the update, then notify you when it's ready to reopen."
                    } else {
                        "Vera will close to install the update. Reopen it from your home screen when it finishes."
                    }
                    activity.runOnUiThread {
                        Toast.makeText(activity, installingMsg, Toast.LENGTH_LONG).show()
                    }
                }
                session.commit(done.intentSender)
            }
            true
        } catch (_: Exception) {
            createdId?.let { Updates.onInstallSessionCommitFailed(activity, it) }
            false // the installer screen instead
        }
    }
}

/** Hears how an update's install went: brings up Android's "Install?" when it wants to ask, notifies/relaunches after success, or says why it failed */
class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            Updates.onPackageReplaced(context)
            return
        }
        val sessionId = intent.getIntExtra(
            PackageInstaller.EXTRA_SESSION_ID,
            intent.getIntExtra(Phone.EXTRA_VERA_SESSION_ID, -1),
        )
        if (sessionId < 0) return
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        // STATUS_PENDING_USER_ACTION only applies to a live in-memory session; terminal results
        // (STATUS_SUCCESS, STATUS_FAILURE_ABORTED, failures) still pass to Updates so persisted
        // post-update state is reconciled even when Android restarted the process.
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION && !Updates.isActiveInstallSession(sessionId)) return
        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                val confirm = androidx.core.content.IntentCompat.getParcelableExtra(
                    intent,
                    Intent.EXTRA_INTENT,
                    Intent::class.java,
                )
                if (confirm == null) {
                    VeraCrashLog.record(context, "update", "installConfirm", "MissingConfirmIntent")
                    Updates.onInstallPendingUserAction(
                        context = context,
                        sessionId = sessionId,
                        inForeground = true,
                        launchSucceeded = false,
                    )
                    return
                }
                val fg = Phone.foregroundActivity()
                if (fg != null) {
                    val launched = try {
                        fg.startActivity(confirm)
                        true
                    } catch (e: Exception) {
                        VeraCrashLog.record(context, "update", "installConfirm", e.javaClass.simpleName)
                        false
                    }
                    Updates.onInstallPendingUserAction(
                        context = context,
                        sessionId = sessionId,
                        inForeground = true,
                        launchSucceeded = launched,
                    )
                } else if (Phone.nativeScreens()) {
                    // Phone UI is backgrounded: defer launching the confirmation until MainActivity resumes
                    // so Android's background-activity-launch restriction doesn't silently drop it.
                    Phone.storeDeferredInstallConfirm(sessionId, confirm)
                    Updates.onInstallPendingUserAction(
                        context = context,
                        sessionId = sessionId,
                        inForeground = false,
                        launchSucceeded = true,
                    )
                } else {
                    val launched = try {
                        context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                        true
                    } catch (e: Exception) {
                        VeraCrashLog.record(context, "update", "installConfirm", e.javaClass.simpleName)
                        false
                    }
                    Updates.onInstallPendingUserAction(
                        context = context,
                        sessionId = sessionId,
                        inForeground = true,
                        launchSucceeded = launched,
                    )
                }
            }
            PackageInstaller.STATUS_SUCCESS -> {
                Phone.clearSessionHooks(context, sessionId)
                Updates.onInstallStatus(context, sessionId, status, null)
            }
            PackageInstaller.STATUS_FAILURE_ABORTED -> {
                Phone.clearSessionHooks(context, sessionId)
                Updates.onInstallStatus(context, sessionId, status, null)
            }
            else -> {
                Phone.clearSessionHooks(context, sessionId)
                val statusMessage = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
                val handled = Updates.onInstallStatus(context, sessionId, status, statusMessage)
                if (handled && com.notdxbi.dxbi.tv.phone.ui.shared.VeraUpdatePrompt.offer.value == null) {
                    Toast.makeText(context, Updates.userFacingInstallError(status, statusMessage), Toast.LENGTH_LONG).show()
                }
            }
        }
    }
}
