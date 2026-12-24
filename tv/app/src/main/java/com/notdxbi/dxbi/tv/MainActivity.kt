package com.notdxbi.dxbi.tv

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.speech.RecognizerIntent
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.SslErrorHandler
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import org.json.JSONObject
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.notdxbi.dxbi.tv.diagnostics.VeraCrashLog
import com.notdxbi.dxbi.tv.diagnostics.VeraHostMoveNotice
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.util.Locale

/**
 * dx.bi TV: Stremio's web app with dx.bi built in, steered with the remote. Streams play in
 * [PlayerActivity]; this screen stays alive underneath so Stremio keeps the watch progress.
 */
class MainActivity : AppCompatActivity() {

    private lateinit var web: VeraWebView
    @Volatile private var webReady = false
    private var injectedAtStart = false
    private var lastBack = 0L
    private var playbackListener: PlaybackBus.Listener? = null
    @Volatile private var pageAlive = true
    private var cachedWebViewVersion: String? = null
    private val pendingJsLock = Any()
    private val pendingJs = ArrayDeque<String>()
    private var pendingStremioLink: Uri? = null
    private var stremioEntryUrl: String = STREMIO_URL
    private var lastOriginRecoveryMs = 0L

    /**
     * WebView whose window visibility can stay reported as VISIBLE while an opaque [PlayerActivity]
     * holds the transition cover on top, preventing Chromium's hidden-page intensive timer throttling
     * (1 s -> 60 s after 5 min) from stalling Play Next / Quality switch / retry resolution.
     */
    internal class VeraWebView(context: android.content.Context) : WebView(context) {
        private var keepVisible = false

        /**
         * Set while the phone's screens cover the page (Phone.attach): screen readers get nothing from it, not
         * even its own tree of the page (a WebView hands that out through its node provider whatever
         * importantForAccessibility says, and the hidden Home page's ~79 links were in the tree, UX audit #17).
         * Cleared, the page is read as any page is.
         */
        var coveredForAccessibility = false
            set(value) {
                if (field == value) return
                field = value
                importantForAccessibility =
                    if (value) View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS else View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
            }

        /**
         * The page under the phone's screens is never seen: it isn't drawn (each scrolled frame drew both). It keeps
         * its size, its timers and its place in the window, so its work goes on.
         */
        override fun draw(canvas: android.graphics.Canvas) {
            if (coveredForAccessibility) return
            super.draw(canvas)
        }

        override fun getAccessibilityNodeProvider(): android.view.accessibility.AccessibilityNodeProvider? =
            if (coveredForAccessibility) null else super.getAccessibilityNodeProvider()

        override fun requestSendAccessibilityEvent(child: View, event: android.view.accessibility.AccessibilityEvent): Boolean =
            !coveredForAccessibility && super.requestSendAccessibilityEvent(child, event)

        override fun sendAccessibilityEventUnchecked(event: android.view.accessibility.AccessibilityEvent?) {
            if (!coveredForAccessibility) super.sendAccessibilityEventUnchecked(event)
        }
        private var realWindowVisibility = View.GONE
        private var hasRealWindowVisibility = false

        override fun onAttachedToWindow() {
            super.onAttachedToWindow()
            if (!hasRealWindowVisibility) realWindowVisibility = windowVisibility
            if (keepVisible) super.onWindowVisibilityChanged(View.VISIBLE)
        }

        override fun onWindowVisibilityChanged(visibility: Int) {
            realWindowVisibility = visibility
            hasRealWindowVisibility = true
            super.onWindowVisibilityChanged(if (keepVisible) View.VISIBLE else visibility)
        }

        internal var onOriginDrifted: (() -> Unit)? = null

        override fun evaluateJavascript(script: String, resultCallback: android.webkit.ValueCallback<String>?) {
            val current = url
            if (!isStremioPageUrl(current)) {
                if (shouldReloadDriftedOrigin(current)) onOriginDrifted?.invoke()
                resultCallback?.onReceiveValue("null")
                return
            }
            super.evaluateJavascript(script, resultCallback)
        }

        internal fun evaluateStartScript(pageUrl: String?, script: String) {
            if (isStremioPageUrl(pageUrl)) {
                super.evaluateJavascript(script, null)
            }
        }

        fun setKeepVisible(keep: Boolean) {
            if (keepVisible == keep) return
            keepVisible = keep
            val target = if (keep) View.VISIBLE else if (hasRealWindowVisibility) realWindowVisibility else windowVisibility
            super.onWindowVisibilityChanged(target)
            if (keep) {
                onResume()
                resumeTimers()
            }
        }
    }

    private fun setTransitionAwake(awake: Boolean) {
        if (::web.isInitialized && pageAlive) {
            web.setKeepVisible(awake)
            if (awake && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                runCatching { web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false) }
            }
        }
    }

    internal fun ownsPlaybackPage(): Boolean =
        playbackListener != null && pageAlive && !isFinishing && !isDestroyed && PlaybackBus.listener === playbackListener

    private var activeVoiceRequestId: String? = null

    private val voiceLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val reqId = activeVoiceRequestId
        activeVoiceRequestId = null
        if (reqId.isNullOrEmpty()) return@registerForActivityResult
        if (result.resultCode == Activity.RESULT_OK) {
            val spoken = result.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()?.trim().orEmpty()
            js("window.__dxbiTv && window.__dxbiTv.onVoiceResult && window.__dxbiTv.onVoiceResult(${JSONObject.quote(reqId)}, ${JSONObject.quote(spoken)}, ${if (spoken.isEmpty()) "\"empty\"" else "\"\""})")
        } else {
            js("window.__dxbiTv && window.__dxbiTv.onVoiceResult && window.__dxbiTv.onVoiceResult(${JSONObject.quote(reqId)}, \"\", \"cancelled\")")
        }
    }

    fun startVoiceSearch(requestId: String, prompt: String) {
        if (requestId.isBlank()) return
        if (activeVoiceRequestId != null) {
            js("window.__dxbiTv && window.__dxbiTv.onVoiceResult && window.__dxbiTv.onVoiceResult(${JSONObject.quote(requestId)}, \"\", \"busy\")")
            return
        }
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            if (prompt.isNotBlank()) putExtra(RecognizerIntent.EXTRA_PROMPT, prompt)
        }
        activeVoiceRequestId = requestId
        try {
            voiceLauncher.launch(intent)
        } catch (_: ActivityNotFoundException) {
            activeVoiceRequestId = null
            js("window.__dxbiTv && window.__dxbiTv.onVoiceResult && window.__dxbiTv.onVoiceResult(${JSONObject.quote(requestId)}, \"\", \"unavailable\")")
        } catch (_: Exception) {
            activeVoiceRequestId = null
            js("window.__dxbiTv && window.__dxbiTv.onVoiceResult && window.__dxbiTv.onVoiceResult(${JSONObject.quote(requestId)}, \"\", \"unavailable\")")
        }
    }

    /**
     * A 4K TV would draw the page at 3840 px, four times the work and memory of 1080p, on hardware
     * that often has under 2 GB: the page is drawn at 1080p and scaled up. Videos aren't affected,
     * they play in their own window.
     */
    private val bridge by lazy { Bridge(this) }

    private fun webSize(): FrameLayout.LayoutParams {
        val full = resources.displayMetrics
        val phone = bridge.isPhone()
        if (phone || full.widthPixels <= MAX_PAGE_WIDTH) {
            return FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT)
        }
        val scale = full.widthPixels / MAX_PAGE_WIDTH.toFloat()
        web.pivotX = 0f
        web.pivotY = 0f
        web.scaleX = scale
        web.scaleY = scale
        return FrameLayout.LayoutParams(MAX_PAGE_WIDTH, Math.round(full.heightPixels / scale))
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Vera (phone, singleTop): the app's icon over a task already open shows that task as it was left, never a
        // second copy of this screen over the player
        // (not a link handed on by VeraLink: that one is the only copy, when the task has none left)
        if (BuildConfig.PHONE_UI && !isTaskRoot && intent?.action == Intent.ACTION_MAIN && intent.hasCategory(Intent.CATEGORY_LAUNCHER) && !intent.hasExtra("vera.link")) { finish(); return }
        // (a phone's screen sleeps as in any app while browsing; the player keeps it on, VeraKeepScreen.kt)
        if (!BuildConfig.PHONE_UI || !bridge.isPhone()) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        hideSystemBars()

        if (!webViewIsRecentEnough()) return

        // Debug builds can be inspected from a computer (chrome://inspect)
        if (applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0) WebView.setWebContentsDebuggingEnabled(true)
        val root = FrameLayout(this)
        setContentView(root)
        // dx.bi for phones, and the TV with NATIVE_TV: native screens over the page (none on a TV without it: see PhoneHooks.kt)
        // Attach Compose first there so frame 1 draws cached Home/Who's Watching immediately
        // before Chromium WebView initialization runs on the next frame.
        val nativeUi = if (BuildConfig.PHONE_UI) bridge.isPhone() else BuildConfig.NATIVE_TV
        if (nativeUi) Phone.attach(this, root, ::js)

        playbackListener = object : PlaybackBus.Listener {
            override fun onProgress(positionMs: Long, durationMs: Long, paused: Boolean, playbackId: String, creditsAtSec: Double, seek: Boolean) {
                // (Vera, REV 128: the player's validated credits start, seconds, for Play Next's earlier trigger; 0 when none)
                val credits = if (creditsAtSec > 0.0 && creditsAtSec.isFinite()) creditsAtSec else 0.0
                js("window.__dxbiTv && window.__dxbiTv.onProgress($positionMs, $durationMs, $paused, ${JSONObject.quote(playbackId)}, $credits, $seek)")
            }

            // The page takes the details from PlaybackBus (a restarted page picks them up as it loads)
            override fun onPartyTick(positionMs: Long, durationMs: Long, paused: Boolean, buffering: Boolean, rate: Float, playbackId: String) {
                js("window.__dxbiTv && window.__dxbiTv.onPartyTick($positionMs, $durationMs, $paused, $buffering, $rate, ${JSONObject.quote(playbackId)})")
            }

            override fun onPartyLeave() {
                js("window.__dxbi && window.__dxbi.partyLeave()")
            }

            override fun onClosed() {
                js("window.__dxbiTv && window.__dxbiTv.playerClosed && window.__dxbiTv.playerClosed()")
            }

            override fun onCancelNext(nextToken: Int) {
                js("window.__dxbiTv && window.__dxbiTv.cancelNext && window.__dxbiTv.cancelNext($nextToken)")
            }

            override fun onPlayerShown(playbackId: String) {
                js("window.__dxbiTv?.playerShown?.(${JSONObject.quote(playbackId)})")
            }

            override fun onMoved(playbackId: String, veraTarget: String) {
                js("window.__dxbiTv?.playbackMoved?.(${JSONObject.quote(playbackId)}, ${JSONObject.quote(veraTarget)})")
            }

            override fun onPickedUp() {
                js("window.__dxbiTv?.restoreCastPlayback?.()")
            }

            override fun onTransitionAwake(awake: Boolean) {
                runOnUiThread {
                    if (ownsPlaybackPage()) setTransitionAwake(PlaybackBus.isTransitionAwake())
                }
            }

            override fun onFallbackLaunch(json: String) {
                runOnUiThread {
                    if (PlaybackBus.listener !== playbackListener || PlaybackBus.activePlayback != json) return@runOnUiThread
                    if (!ownsPlaybackPage()) {
                        PlaybackBus.cancelFallback(PlaybackBus.playToken(json))
                        val stream = JSONObject(json)
                        PlaybackBus.closed(stream.optLong("startMs"), 0L, ended = false, error = null, playbackId = stream.optString("playbackId"))
                        return@runOnUiThread
                    }
                    launchOrQueue(json, fallback = true)
                }
            }

            override fun onFallbackCancelled(token: Int) {
                runOnUiThread {
                    if (isDestroyed || PlaybackBus.listener !== playbackListener) return@runOnUiThread
                    val pending = pendingPlayerLaunch
                    if (pending?.fallback == true && PlaybackBus.playToken(pending.json) == token) {
                        cancelPendingPlayerLaunch()
                    }
                }
            }
        }

        PlaybackBus.listener = playbackListener
        if (PlaybackBus.isTransitionAwake()) setTransitionAwake(true)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (::web.isInitialized) goBack()
                else if (!PlaybackBus.cancelActiveFallbackOrCover()) handleBackExit()
            }
        })

        // Vera (REV 148): the page's address moved, which signs everyone out once: where there are no phone screens
        // to say why on their sign-in screen (a TV), a one-time notice does
        // (decided before the page loads and reports this launch's account to the problem log)
        if (!Phone.nativeScreens()) VeraHostMoveNotice.offerOnTv(this)

        // (Vera: a phone's stremio:// links come through VeraLink, as an extra on the app's own start)
        val link = intent?.data ?: intent?.getStringExtra("vera.link")?.let(android.net.Uri::parse)

        val pluginUrl = "$PLUGIN_SCRIPT_PATH?v=${Uri.encode(Updates.pluginVersionKey(this))}"
        // (REV 189: dxbi-tv.js and the phone's dxbi-engine.js as two scripts, each named for its file and starting on its
        // first line, so an error's stack says "dxbi-tv.js:1234" at that file's own line, which the problem log keeps)
        val readStartScript = {
            val tv = assets.open("dxbi-tv.js").bufferedReader().use { it.readText() }
            val engine = Phone.pageScript(this)
            listOfNotNull(
                "window.__veraPluginUrl=${JSONObject.quote(pluginUrl)}; " + tv.replace(Bridge.PLACEHOLDER, Bridge.TOKEN) +
                    "\n//# sourceURL=dxbi-tv.js\n",
                engine.takeIf { it.isNotBlank() }?.let {
                    it.removePrefix("\n").replace(Bridge.PLACEHOLDER, Bridge.TOKEN) + "\n//# sourceURL=dxbi-engine.js\n"
                },
            )
        }

        if (nativeUi) {
            // Read APK bridge assets off-main while Compose draws frame 1, then attach hidden WebView underneath.
            val scriptFuture = java.util.concurrent.CompletableFuture.supplyAsync { readStartScript() }
            root.post {
                if (!pageAlive || isFinishing || isDestroyed) return@post
                scriptFuture.whenComplete { script, err ->
                    runOnUiThread {
                        if (!pageAlive || isFinishing || isDestroyed) return@runOnUiThread
                        val resolved = if (err == null && script != null) {
                            script
                        } else {
                            VeraCrashLog.record(this@MainActivity, "crash", "start-script")
                            runCatching { readStartScript() }.getOrElse {
                                android.util.Log.e("dxbi", "Failed to read bridge start script", it)
                                emptyList()
                            }
                        }
                        if (resolved.isNotEmpty()) {
                            initWebView(root, nativeUi = true, initialLink = link, startScripts = resolved)
                        }
                    }
                }
            }
        } else {
            initWebView(root, nativeUi = false, initialLink = link, startScripts = readStartScript())
            Phone.attach(this, root, ::js)
        }

        Updates.onAppStarted(this)
        Updates.checkPlugin(this)
        Updates.checkApp(this)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun initWebView(root: FrameLayout, nativeUi: Boolean, initialLink: Uri?, startScripts: List<String>) {
        web = VeraWebView(this)
        web.onOriginDrifted = {
            if (pageAlive) {
                val now = android.os.SystemClock.uptimeMillis()
                if (now - lastOriginRecoveryMs >= 1000L) {
                    lastOriginRecoveryMs = now
                    web.loadUrl(stremioEntryUrl)
                }
            }
        }
        if (nativeUi) {
            // Keep WebView underneath ComposeView and invisible to TalkBack.
            web.coveredForAccessibility = true
            root.addView(web, 0, webSize())
        } else {
            root.addView(web, webSize())
        }
        web.setBackgroundColor(getColor(R.color.background))
        web.isFocusable = !nativeUi
        web.isFocusableInTouchMode = !nativeUi

        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(false)
            builtInZoomControls = false
            // A desktop browser's identity (Stremio's web app is made for one), plus dx.bi TV's mark
            userAgentString = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) " +
                "Chrome/${chromeVersion()} Safari/537.36 dxbi-tv/${BuildConfigVersion.name(this@MainActivity)}"
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true)

        web.addJavascriptInterface(bridge, "DxbiTV")
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            // (in the order added: dxbi-tv.js, then the phone's engine)
            for (script in startScripts) WebViewCompat.addDocumentStartJavaScript(web, script, setOf(STREMIO_ORIGIN))
            injectedAtStart = true
        }

        web.webChromeClient = object : WebChromeClient() {
            // A video that hasn't drawn its first frame shows WebView's grey play button: show nothing
            override fun getDefaultVideoPoster(): Bitmap = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)
        }
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                val url = request.url
                val urlStr = url.toString()
                if (request.isForMainFrame && !isStremioPageUrl(urlStr)) {
                    return WebResourceResponse(
                        "text/plain",
                        "utf-8",
                        403,
                        "Forbidden",
                        emptyMap(),
                        java.io.ByteArrayInputStream(ByteArray(0)),
                    )
                }
                if (isStremioPageUrl(urlStr) && url.host == STREMIO_HOST && url.path == PLUGIN_SCRIPT_PATH) {
                    val stream = runCatching { Updates.wrappedPluginStream(this@MainActivity) }.getOrNull() ?: return null
                    return WebResourceResponse(
                        "application/javascript",
                        "utf-8",
                        200,
                        "OK",
                        mapOf(
                            "Cache-Control" to "public, max-age=31536000, immutable",
                            "Access-Control-Allow-Origin" to STREMIO_ORIGIN,
                        ),
                        stream,
                    )
                }
                return Phone.intercept(request) ?: super.shouldInterceptRequest(view, request)
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                // Older WebViews can't run a script before the page: run it as early as possible instead
                if (!injectedAtStart && isStremioPageUrl(url)) {
                    for (script in startScripts) web.evaluateStartScript(url, script)
                }
            }

            // The page's engine crashed, or Android took its memory back (TVs with 1.5–2 GB): without
            // this, Android closes dx.bi straight back to the home screen
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                val crashed = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && detail.didCrash()
                if (crashed) VeraCrashLog.record(this@MainActivity, "crash", "renderer")
                Phone.pageGone()
                recoverFromCrash(crashed)
                return true
            }

            // Native screens say so and load it again; the page itself shows WebView's own error
            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) Phone.pageFailed()
            }

            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
                if (request.isForMainFrame) Phone.pageFailed()
            }

            // (a TV whose clock is wrong trusts no certificate)
            override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
                super.onReceivedSslError(view, handler, error)
                if (isStremioPageUrl(error.url)) Phone.pageFailed()
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                // Embedded trailers stay in the page
                if (!request.isForMainFrame || isStremioPageUrl(url.toString())) return false
                if (url.scheme.equals("stremio", ignoreCase = true)) {
                    openStremioLink(url)
                    return true
                }
                // Everything else leaves the app (sign-in pages, links in descriptions…) if allowed
                if (isAllowedExternalScheme(url.scheme)) {
                    openExternal(url.toString())
                }
                return true
            }
        }

        if (PlaybackBus.isTransitionAwake()) setTransitionAwake(true)

        val link = pendingStremioLink.also { pendingStremioLink = null } ?: initialLink
        // (on a phone the link goes to the native Addons screen, and the hidden page boots directly at #/dxbi
        // so Stremio Web never mounts Board or fetches duplicate catalogs/posters out of sight)
        val initialUrl = if (nativeUi) "$STREMIO_URL#/dxbi" else STREMIO_URL
        stremioEntryUrl = initialUrl
        if (link?.scheme == "stremio" && !Phone.addonLink(link)) openStremioLink(link) else web.loadUrl(initialUrl)
        if (!nativeUi) web.requestFocus()

        // Mark ready and flush queued js() calls atomically so later callers cannot overtake queued ones.
        synchronized(pendingJsLock) {
            webReady = true
            while (pendingJs.isNotEmpty()) {
                val code = pendingJs.removeFirst()
                web.post { evalOnStremioOrigin(code) }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        val uri = (intent.data ?: intent.getStringExtra("vera.link")?.let(android.net.Uri::parse))?.takeIf { it.scheme == "stremio" } ?: return
        if (Phone.addonLink(uri)) return
        // The "update your web engine" message is showing, or the WebView under native screens hasn't mounted yet
        if (!::web.isInitialized) {
            if ((BuildConfig.PHONE_UI || BuildConfig.NATIVE_TV) && pageAlive) pendingStremioLink = uri
            return
        }
        openStremioLink(uri)
    }

    override fun onResume() {
        super.onResume()
        hideSystemBars()
        // (Vera, phone: the page went while the player was open: it starts again now the app shows)
        veraRestartAgain?.let { again ->
            veraRestartAgain = null
            restartAfterCrash(again)
            return
        }
        if (::web.isInitialized) {
            web.requestFocus()
            // TV WebView fires visibilitychange rather than DOM window focus on Activity resume,
            // so trigger coreHub's guarded resumeSync explicitly; Phone already syncs via VeraFreshen (ON_START).
            if (!BuildConfig.PHONE_UI) {
                evalOnStremioOrigin("window.__veraResumeSync&&window.__veraResumeSync()")
            }
        }
        Updates.onResume(this)
    }

    private data class PlayerLaunch(val json: String, val fallback: Boolean)
    private var pendingPlayerLaunch: PlayerLaunch? = null

    override fun onPostResume() {
        super.onPostResume()
        val launch = pendingPlayerLaunch ?: return
        pendingPlayerLaunch = null
        if (PlaybackBus.activePlayback == launch.json) launchPlayer(launch)
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        // Play/pause keys on the Home screen do nothing useful in the page: keep them from scrolling it
        if (event.keyCode == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE) return true
        // Native TV screens keep the focus themselves (tvui/focus): the page under them can't have it
        if (Phone.key(event)) return true
        return super.dispatchKeyEvent(event)
    }

    private fun handleBackExit() {
        val now = System.currentTimeMillis()
        if (now - lastBack < 2500) finish()
        else {
            lastBack = now
            Toast.makeText(this, "Press Back again to leave Vera", Toast.LENGTH_SHORT).show()
        }
    }

    /** The page decides first (closing a card or menu, going back a screen); on Home, Back twice leaves. */
    private fun goBack() {
        if (PlaybackBus.cancelActiveFallbackOrCover()) return
        web.evaluateJavascript("(window.__dxbiTv && window.__dxbiTv.back()) ? 1 : 0") { handled ->
            if (handled == "1") return@evaluateJavascript
            handleBackExit()
        }
    }

    /**
     * Start the page again in a lighter way: the intro film is the heaviest moment of a start, so it's
     * switched off (it can be switched back on in dx.bi's settings). A second crash soon after says so.
     */
    private fun recoverFromCrash(crashed: Boolean) {
        val state = getSharedPreferences("app", MODE_PRIVATE)
        val now = System.currentTimeMillis()
        val again = now - state.getLong("lastPageCrash", 0) < 3 * 60_000
        state.edit().putLong("lastPageCrash", now).apply()
        android.util.Log.w("dxbi", "page engine gone (crashed=$crashed, again=$again)")

        val settings = getSharedPreferences("plugin-settings", MODE_PRIVATE)
        val dxbi = try { JSONObject(settings.getString("dxbi", "{}") ?: "{}") } catch (_: Exception) { JSONObject() }
        dxbi.put("splash", false)
        settings.edit().putString("dxbi", dxbi.toString()).commit()

        val ownsPage = ownsPlaybackPage()
        pageAlive = false
        cancelPendingPlayerLaunch()
        if (ownsPage) {
            PlaybackBus.cancelFallback()
            PlaybackBus.pageGone()
        }
        bridge.dismissDialogs()
        (web.parent as? ViewGroup)?.removeView(web)
        web.destroy()
        // Vera (phone): a player open over the app plays on (it doesn't need the page), and its close is kept for
        // the page that starts once it's closed (onResume); starting the page again under it is what ran out of memory
        if (BuildConfig.PHONE_UI && PlaybackBus.player != null) {
            veraRestartAgain = again
            return
        }
        restartAfterCrash(again)
    }

    // Vera (phone): the page went while a player was open: whether it was the second time, until the app shows again
    private var veraRestartAgain: Boolean? = null

    private fun restartAfterCrash(again: Boolean) {
        if (again) {
            setContentView(View(this))
            val message = if (BuildConfig.PHONE_UI) {
                "Vera's screen stopped twice in a row on this phone, usually because the phone is short of memory. Closing other apps helps. Try again?"
            } else {
                "Vera's screen stopped twice in a row on this TV, usually because the TV is short of memory. Closing other apps (or restarting the TV) helps. Try again?"
            }
            AlertDialog.Builder(this)
                .setTitle("Vera keeps stopping")
                .setMessage(message)
                .setCancelable(false)
                .setPositiveButton("Try again") { _, _ -> recreate() }
                .setNegativeButton("Close") { _, _ -> finish() }
                .show()
        } else {
            recreate()
        }
    }

    fun play(json: String) {
        if (Phone.reportSavedPlayback(this, json)) return
        val rawToken = PlaybackBus.playToken(json)
        val pending = pendingPlayerLaunch
        if (rawToken > 0 && pending != null && PlaybackBus.playToken(pending.json) == rawToken) return
        cancelPendingPlayerLaunch()
        val fallback = PlaybackBus.hasFallback(rawToken)
        if (!fallback) PlaybackBus.cancelFallback()
        Phone.preparePlayback(json)
        PlaybackBus.started(json)
        // (the phone app can send it to another app, a Chromecast or a download instead)
        if (Phone.play(this, json)) {
            val startingToken = PlaybackBus.consumeFallbackForPlay(rawToken)
            PlaybackBus.pageGone()
            PlaybackBus.dismissCover(startingToken, snap = false)
            return
        }
        // Seamless player-to-player handoff (Play Next, Quality switch, automatic retry):
        // the outgoing PlayerActivity holds the screen on solid black and launches the next one directly over it.
        if (PlaybackBus.handoffToNext(json)) return
        // Never park pendingPlayerLaunch behind a lingering PlayerActivity cover: dismiss it so MainActivity resumes immediately.
        if (PlaybackBus.hasActiveCover()) {
            PlaybackBus.takeOverLingeringCover(rawToken)
            launchOrQueue(json, fallback = true)
            return
        }
        launchOrQueue(json, fallback)
    }

    private fun launchOrQueue(json: String, fallback: Boolean) {
        val launch = PlayerLaunch(json, fallback)
        if (!lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED) && PlaybackBus.player?.isClosing != false) {
            pendingPlayerLaunch = launch
            return
        }
        launchPlayer(launch)
    }

    private fun cancelPendingPlayerLaunch() {
        val launch = pendingPlayerLaunch ?: return
        pendingPlayerLaunch = null
        if (launch.json != PlaybackBus.activePlayback) return
        val pid = JSONObject(launch.json).optString("playbackId")
        PlaybackBus.cancelMainLaunchTimeout(pid.ifEmpty { null })
        val rawToken = PlaybackBus.playToken(launch.json)
        if (launch.fallback) PlaybackBus.cancelFallback(rawToken) else PlaybackBus.dismissCover(rawToken, snap = false)
        PlaybackBus.closed(0, 0, ended = false, error = null, playbackId = pid)
    }

    private fun launchPlayer(launch: PlayerLaunch) {
        val json = launch.json
        val rawToken = PlaybackBus.playToken(json)
        val expired = launch.fallback && !PlaybackBus.isFallbackCurrent(rawToken)
        val token = PlaybackBus.consumeFallbackForPlay(rawToken)
        val pid = JSONObject(json).optString("playbackId")
        val cancelledCover = PlaybackBus.isCoverCancelled(token)
        if (expired || cancelledCover || PlaybackBus.takeQueuedClose(pid)) {
            PlaybackBus.dismissCover(token, snap = false)
            PlaybackBus.closed(0, 0, ended = false, error = null, playbackId = pid)
            return
        }
        val launchFailed: () -> Unit = {
            PlaybackBus.dismissCover(token, snap = false)
            PlaybackBus.closed(0, 0, ended = false, error = null, playbackId = pid)
            Toast.makeText(this, "Couldn't open the Android player.", Toast.LENGTH_SHORT).show()
        }
        if (!PlayerActivity.start(this, json, seamless = true, startingToken = token)) {
            launchFailed()
            return
        }
        PlaybackBus.armMainLaunchTimeout(pid, json, token) {
            if (ownsPlaybackPage() && PlaybackBus.activePlayback == json && PlaybackBus.player?.playbackIdForBus() != pid) {
                launchFailed()
            }
        }
    }

    fun openExternal(url: String) = openExternalInternal(url, allowMarket = false)

    private fun openExternalInternal(url: String, allowMarket: Boolean) {
        val trimmed = url.trim()
        if (!isAllowedExternalUrl(trimmed, allowMarket = allowMarket)) return
        val uri = Uri.parse(trimmed)
        if (!isAllowedExternalScheme(uri.scheme, allowMarket = allowMarket)) return
        val scheme = uri.scheme?.lowercase(Locale.US)
        if ((scheme == "http" || scheme == "https") && uri.host.isNullOrBlank()) return
        // YouTube (trailers): the TV's YouTube app, asked for by name. Google TV hands a plain YouTube
        // link to a "no browser" stub instead of the app
        val host = uri.host?.lowercase(Locale.US)
        if ((scheme == "http" || scheme == "https") && (host == "youtube.com" || host?.endsWith(".youtube.com") == true || host == "youtu.be")) {
            for (pkg in listOf("com.google.android.youtube.tv", "com.amazon.firetv.youtube", "com.google.android.youtube")) {
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, uri).setPackage(pkg))
                    return
                } catch (_: Exception) { /* not on this TV: the next one */ }
            }
        }
        try {
            startActivity(Intent(Intent.ACTION_VIEW, uri))
        } catch (_: Exception) {
            Toast.makeText(this, "No app on this TV can open that link", Toast.LENGTH_SHORT).show()
        }
    }

    /** Loads Stremio's page again after it failed */
    internal fun reloadPage() {
        if (pageAlive && ::web.isInitialized) web.loadUrl(stremioEntryUrl)
    }

    private fun openStremioLink(uri: Uri) {
        // Vera (phone): the native Addons screen offers to install it; the hidden page stays where it is
        if (Phone.addonLink(uri)) return
        // stremio://host/path/manifest.json → install the addon through Stremio's Addons screen
        val manifest = uri.toString().replaceFirst("stremio://", "https://")
        web.loadUrl("$STREMIO_URL#/addons?addon=" + Uri.encode(manifest))
    }

    private fun ensureStremioOrigin(): Boolean {
        if (!pageAlive || !::web.isInitialized) return false
        val current = web.url
        if (isStremioPageUrl(current)) return true
        if (shouldReloadDriftedOrigin(current)) {
            val now = android.os.SystemClock.uptimeMillis()
            if (now - lastOriginRecoveryMs >= 1000L) {
                lastOriginRecoveryMs = now
                web.loadUrl(stremioEntryUrl)
            }
        }
        return false
    }

    private fun evalOnStremioOrigin(code: String) {
        if (!ensureStremioOrigin()) return
        web.evaluateJavascript(code, null)
    }

    /** Whether the page shows one of its screens with nothing of Vera's over it: no intro, Who's watching or video */
    fun pageFree(answer: (Boolean) -> Unit) {
        if (!::web.isInitialized || !pageAlive) return answer(false)
        if (!ensureStremioOrigin()) return answer(false)
        web.evaluateJavascript(
            "!!document.querySelector('$PAGE_SCREENS') && !document.querySelector('$PAGE_COVERS')",
        ) { answer(it == "true") }
    }

    fun js(code: String) {
        if (webReady) {
            if (pageAlive) web.post { evalOnStremioOrigin(code) }
            return
        }
        if (!pageAlive) return
        synchronized(pendingJsLock) {
            if (!pageAlive) return
            if (webReady) {
                web.post { evalOnStremioOrigin(code) }
            } else if (pendingJs.size < 64) {
                pendingJs.addLast(code)
            } else {
                android.util.Log.w("dxbi", "Dropped queued JS call before WebView ready (queue full)")
            }
        }
    }

    private fun hideSystemBars() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            // Vera: a phone keeps its bars (the time at the top; gestures work on the first swipe); a TV hides both
            val veraPhone = (getSystemService(android.content.Context.UI_MODE_SERVICE) as android.app.UiModeManager).currentModeType !=
                android.content.res.Configuration.UI_MODE_TYPE_TELEVISION && !packageManager.hasSystemFeature(android.content.pm.PackageManager.FEATURE_LEANBACK)
            if (veraPhone) {
                // (the theme's windowFullscreen keeps the status bar away whatever is asked: not on a phone's screens)
                window.clearFlags(android.view.WindowManager.LayoutParams.FLAG_FULLSCREEN)
                show(WindowInsetsCompat.Type.systemBars())
                isAppearanceLightStatusBars = false
                isAppearanceLightNavigationBars = false
                // (see-through on every Android, not only 15 and later: Vera draws under them; no grey scrim)
                @Suppress("DEPRECATION") window.statusBarColor = android.graphics.Color.TRANSPARENT
                @Suppress("DEPRECATION") window.navigationBarColor = android.graphics.Color.TRANSPARENT
                if (android.os.Build.VERSION.SDK_INT >= 29) { window.isStatusBarContrastEnforced = false; window.isNavigationBarContrastEnforced = false }
            }
            else hide(WindowInsetsCompat.Type.systemBars())
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
    }

    private fun chromeVersion(): String =
        (cachedWebViewVersion ?: WebViewCompat.getCurrentWebViewPackage(this)?.versionName)?.substringBefore(" ") ?: "120.0.0.0"

    /**
     * Stremio's web app needs a modern WebView; old TVs that never updated it get told how. Only a
     * version we can actually read counts as too old (Fire TV's own WebView names itself differently).
     */
    private fun webViewIsRecentEnough(): Boolean {
        val name = WebViewCompat.getCurrentWebViewPackage(this)?.versionName.also { cachedWebViewVersion = it } ?: return true
        val major = Regex("""^(\d+)\.""").find(name)?.groupValues?.get(1)?.toIntOrNull() ?: return true
        if (major >= MIN_WEBVIEW) return true
        // Vera: kept until a WebView that works has started (REV 65 review)
        VeraCrashLog.record(this, "crash", "webview", null, major)
        val fireTv = Build.MANUFACTURER.equals("Amazon", ignoreCase = true)
        setContentView(View(this))
        val builder = AlertDialog.Builder(this)
            .setTitle(if (fireTv) "Update your Fire TV" else "Update Android System WebView")
            .setCancelable(false)
        if (fireTv) {
            builder.setMessage("Vera needs a newer web engine than this Fire TV has ($major). Update it under Settings → My Fire TV → About → Check for Updates, then open Vera again.")
                .setPositiveButton("Close") { _, _ -> finish() }
        } else {
            builder.setMessage("Vera needs Android System WebView $MIN_WEBVIEW or newer (this TV has $major). Update it from the Play Store (search \"Android System WebView\"), then open Vera again.")
                .setPositiveButton("Open Play Store") { _, _ ->
                    openExternalInternal("market://details?id=com.google.android.webview", allowMarket = true)
                    finish()
                }
                .setNegativeButton("Close") { _, _ -> finish() }
        }
        builder.show()
        return false
    }

    override fun onDestroy() {
        // recreate() can bring up the new screen before this one is gone: leave its listener alone
        if (PlaybackBus.listener === playbackListener) {
            PlaybackBus.cancelFallback()
            PlaybackBus.cancelMainLaunchTimeout()
            PlaybackBus.listener = null
            PlaybackBus.pageGone()
        }
        cancelPendingPlayerLaunch()
        val wasAlive = pageAlive
        pageAlive = false
        synchronized(pendingJsLock) {
            webReady = false
            pendingJs.clear()
        }
        if (::web.isInitialized && wasAlive) {
            bridge.dismissDialogs()
            web.destroy()
        }
        Phone.detach(this)
        super.onDestroy()
    }

    companion object {
        const val RELEASE_HOST = "vera-web-cxg.pages.dev"
        const val BETA_HOST = "beta.vera-web-cxg.pages.dev"
        val STREMIO_HOST = if (BuildConfig.IS_BETA) BETA_HOST else RELEASE_HOST
        val STREMIO_ORIGIN = "https://$STREMIO_HOST"
        val STREMIO_URL = "$STREMIO_ORIGIN/"
        private const val PLUGIN_SCRIPT_PATH = "/__vera__/dxbi.plugin.js"
        const val MIN_WEBVIEW = 100
        private const val MAX_PAGE_WIDTH = 1920
        private val ALLOWED_EXTERNAL_SCHEMES = setOf("http", "https", "mailto")

        internal fun isAllowedExternalScheme(scheme: String?, allowMarket: Boolean = false): Boolean {
            val normalized = scheme?.trim()?.lowercase(Locale.US) ?: return false
            return normalized in ALLOWED_EXTERNAL_SCHEMES || (allowMarket && normalized == "market")
        }

        internal fun isAllowedExternalUrl(url: String, allowMarket: Boolean = false): Boolean {
            val trimmed = url.trim()
            if (trimmed.isEmpty()) return false
            val colon = trimmed.indexOf(':')
            if (colon <= 0) return false
            val scheme = trimmed.substring(0, colon).lowercase(Locale.US)
            if (!isAllowedExternalScheme(scheme, allowMarket = allowMarket)) return false
            return when (scheme) {
                "http", "https" -> {
                    val rest = trimmed.substring(colon + 1)
                    rest.startsWith("//") && !rest.startsWith("///") && trimmed.toHttpUrlOrNull() != null
                }
                "mailto" -> trimmed.substring(colon + 1).isNotBlank()
                "market" -> allowMarket && trimmed.startsWith("market://", ignoreCase = true)
                else -> false
            }
        }

        internal fun isStremioPageUrl(url: String?, stremioHost: String = STREMIO_HOST): Boolean {
            val parsed = url?.trim()?.toHttpUrlOrNull() ?: return false
            return parsed.scheme.equals("https", ignoreCase = true) &&
                parsed.host == stremioHost &&
                parsed.port == 443
        }

        internal fun shouldReloadDriftedOrigin(url: String?, stremioHost: String = STREMIO_HOST): Boolean {
            val trimmed = url?.trim().orEmpty()
            if (trimmed.isEmpty() || trimmed.equals("about:blank", ignoreCase = true)) return false
            return !isStremioPageUrl(trimmed, stremioHost)
        }
        // SPLASH_READY in dxbi.plugin.js (Home's rows, a details page, Settings…)
        private const val PAGE_SCREENS = """[class*="meta-item-container"], [class*="metadetails-container"], [class*="settings-content"], [class*="addons-content"]"""
        private const val PAGE_COVERS = """.dx-splash:not(.is-done), .dxe-who, .vera-tv2-who, .vera-tv2-welcome, [class*="player-container"]"""
    }
}
