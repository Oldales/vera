package com.notdxbi.dxbi.tv

import android.content.Context
import android.app.AlertDialog
import android.webkit.JavascriptInterface
import android.widget.Toast
import org.json.JSONObject
import java.security.MessageDigest
import java.security.SecureRandom
import com.notdxbi.dxbi.tv.diagnostics.VeraCrashLog
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.diagnostics.VeraOpTimes
import com.notdxbi.dxbi.tv.diagnostics.VeraPluginSecrets
import com.notdxbi.dxbi.tv.playback.VeraPlayTiming
import com.notdxbi.dxbi.tv.ranking.VeraSearchRankingCore

/**
 * What the page (dxbi-tv.js) can ask the app for: the plugin, its settings, and playback.
 *
 * Android hands this object to every frame in the page, embedded YouTube trailers included, so
 * each call carries [TOKEN]: it's written into dxbi-tv.js, which only runs on Stremio's own page.
 */
class Bridge(private val activity: MainActivity) {

    private val prefs = activity.getSharedPreferences("plugin-settings", Context.MODE_PRIVATE)
    private val settingsCache = HashMap<String, Pair<String, JSONObject>>()
    private var torrentDialog: AlertDialog? = null
    private var torrentRequestId = 0

    @JavascriptInterface
    fun veraPendingProblems(token: String, account: String): String =
        if (allowed(token)) VeraCrashLog.pending(activity, account) else ""

    @JavascriptInterface
    fun veraProblemQueued(token: String, account: String, id: String) {
        if (allowed(token)) VeraCrashLog.acknowledge(activity, account, id)
    }

    @JavascriptInterface
    fun veraProblemsQueued(token: String, account: String, idsJson: String) {
        if (!allowed(token)) return
        val ids = try { org.json.JSONArray(idsJson).let { list -> List(list.length()) { list.optString(it) } } } catch (_: Exception) { return }
        VeraCrashLog.acknowledgeAll(activity, account, ids.filter { it.isNotEmpty() })
    }

    @JavascriptInterface
    fun veraProblemAccount(token: String, account: String) {
        if (allowed(token)) VeraCrashLog.current(activity, account)
        if (allowed(token)) VeraOpTimes.belongsTo(account) // (REV 120)
    }

    private fun allowed(token: String): Boolean =
        MessageDigest.isEqual(token.toByteArray(), TOKEN.toByteArray())

    /** The Vera plugin: the one built in, or a newer one it has updated itself to */
    @JavascriptInterface
    fun pluginSource(token: String): String = if (!allowed(token)) "" else try {
        Updates.pluginSource(activity)
    } catch (_: Exception) {
        ""
    }

    /** A plugin's saved settings, as a JSON object (what Stremio Enhanced keeps in <plugin>.plugin.json) */
    @JavascriptInterface
    fun getSettings(token: String, plugin: String): String {
        if (!allowed(token)) return "{}"
        val raw = prefs.getString(plugin, "{}") ?: "{}"
        return VeraPluginSecrets.mergeForReader(activity, plugin, raw)
    }

    @JavascriptInterface
    fun saveSetting(token: String, plugin: String, key: String, valueJson: String) {
        if (!allowed(token)) return
        synchronized(this) {
            val value: Any? = try { JSONObject("{\"v\":$valueJson}").opt("v") } catch (_: Exception) { valueJson }
            if (VeraPluginSecrets.isSecretKey(plugin, key)) {
                if (!VeraPluginSecrets.saveSecret(activity, key, value)) keyNotSaved(key, value)
                settingsCache.remove(plugin)
                return
            }
            val raw = prefs.getString(plugin, "{}") ?: "{}"
            val cached = settingsCache[plugin]
            val all = if (cached != null && cached.first == raw) {
                cached.second
            } else {
                try { JSONObject(raw) } catch (_: Exception) { JSONObject() }
            }
            all.put(key, value ?: JSONObject.NULL)
            val serialized = all.toString()
            settingsCache[plugin] = serialized to all
            val save = { prefs.edit().putString(plugin, serialized).apply() }
            if (plugin == "dxbi" && key == "veraProblemLog") VeraCrashLog.saveSwitch(activity, save) else save()
        }
    }

    // (several keys can arrive together, from the viewer's other devices: said once)
    private var keyNoticeAt = 0L

    private fun keyNotSaved(key: String, value: Any?) {
        android.util.Log.w("Vera", "$key wasn't saved")
        if (!VeraPluginSecrets.tellsUnsaved(key, VeraPluginSecrets.isRemoval(value))) return
        val now = android.os.SystemClock.elapsedRealtime()
        if (keyNoticeAt > 0L && now - keyNoticeAt < 10_000L) return
        keyNoticeAt = now
        activity.runOnUiThread {
            if (activity.isFinishing || activity.isDestroyed) return@runOnUiThread
            val device = if (isPhone()) "phone" else "TV"
            Phone.updateNotice(activity, "Your key couldn't be saved on this $device. Restart the $device, then enter it again.")
        }
    }

    @JavascriptInterface
    fun play(token: String, json: String) {
        if (!allowed(token)) return
        activity.runOnUiThread {
            if (!activity.ownsPlaybackPage()) return@runOnUiThread
            if (PlaybackBus.activePlayback == json) return@runOnUiThread
            // Vera (REV 128): a next episode / switch / retry whose transition cover was backed out of never starts
            if (PlaybackBus.shouldDropPlay(json)) {
                val nextToken = PlaybackBus.playToken(json)
                activity.js("window.__dxbiTv && window.__dxbiTv.cancelNext && window.__dxbiTv.cancelNext($nextToken)")
                return@runOnUiThread
            }
            VeraPlayTiming.handedOver(json) // (REV 104)
            activity.play(json)
        }
    }

    /** The stream the native player has right now (the page lost track of it if it restarted), or "" */
    @JavascriptInterface
    fun activePlayback(token: String): String = if (!allowed(token)) "" else PlaybackBus.activePlayback ?: ""

    /** Watch party: what the party wants the native player to do */
    @JavascriptInterface
    fun control(token: String, json: String) {
        if (!allowed(token)) return
        activity.runOnUiThread { PlaybackBus.dispatchControl(json) }
    }

    /** How the native player closed while the page was restarting (so it couldn't be told), or "" */
    @JavascriptInterface
    fun takePendingClose(token: String): String {
        if (!allowed(token)) return ""
        return PlaybackBus.takePendingClose() ?: ""
    }

    @JavascriptInterface
    fun peekPendingClose(token: String): String = if (allowed(token)) PlaybackBus.peekPendingClose().orEmpty() else ""

    @JavascriptInterface
    fun ackPendingClose(token: String, received: String) {
        if (allowed(token)) PlaybackBus.ackPendingClose(received)
    }

    @JavascriptInterface
    fun openExternal(token: String, url: String) {
        if (!allowed(token)) return
        if (!MainActivity.isAllowedExternalUrl(url)) return
        activity.runOnUiThread { activity.openExternal(url) }
    }

    // Vera: "Check for updates" in the page's profile menu
    @JavascriptInterface
    fun veraCheckUpdates(token: String) {
        if (!allowed(token)) return
        Updates.checkApp(activity, veraAsked = true)
    }

    // Vera (TV2): native Android TV voice search via RecognizerIntent (correlated by requestId)
    @JavascriptInterface
    fun veraVoiceSearch(token: String, requestId: String, prompt: String) {
        if (!allowed(token)) return
        activity.runOnUiThread {
            if (!activity.isFinishing && !activity.isDestroyed) activity.startVoiceSearch(requestId, prompt)
        }
    }

    // Vera (TV2): shared pure-Kotlin search ranking core (one source of truth across mobile and TV)
    @JavascriptInterface
    fun rankSearch(token: String, query: String, rowsJson: String): String =
        if (!allowed(token)) """{"top":null,"rows":[]}""" else VeraSearchRankingCore.rankSearchJson(query, rowsJson)

    // Vera: the page's retry ran out of spares after a format error: the player's offer of another app (none on a TV)
    @JavascriptInterface
    fun veraOfferOtherApp(token: String, streamJson: String, reason: String) {
        if (!allowed(token)) return
        val stream = try { org.json.JSONObject(streamJson) } catch (_: Exception) { return }
        activity.runOnUiThread {
            if (!activity.isFinishing && !activity.isDestroyed) Phone.offerOtherApp(activity, stream, reason) { }
        }
    }

    /** Vera: Play Next / switch / retry ended without starting a next player: dismiss its transition cover */
    @JavascriptInterface
    fun veraNextEnd(token: String, nextToken: Int) {
        if (!allowed(token) || nextToken <= 0) return
        activity.runOnUiThread {
            if (!activity.ownsPlaybackPage()) return@runOnUiThread
            PlaybackBus.endTransition(nextToken)
        }
    }

    @JavascriptInterface
    fun veraNextRefused(token: String, nextToken: Int, verdict: String) {
        if (!allowed(token) || nextToken <= 0) return
        activity.runOnUiThread {
            if (!activity.ownsPlaybackPage()) return@runOnUiThread
            if (Phone.refuseSavedPlayback(nextToken, verdict)) return@runOnUiThread
            PlaybackBus.endTransition(nextToken)
            val message = if (verdict == "deny") {
                com.notdxbi.dxbi.tv.phone.VeraPlayAnswer.DENIED_MESSAGE
            } else {
                com.notdxbi.dxbi.tv.phone.VeraPlayAnswer.UNAVAILABLE_MESSAGE
            }
            com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice.say(activity, message)
        }
    }

    /** Arms the phone's title-page fallback cover before the failed player goes away. */
    @JavascriptInterface
    fun veraResumeFallback(token: String, nextToken: Int, type: String, id: String, videoId: String?, viewer: String?) =
        veraResumeFallback(token, nextToken, type, id, videoId, viewer, false)

    /** [transient]: it didn't start for a reason that isn't the route's (a slow player state, no streaming server yet). */
    @JavascriptInterface
    fun veraResumeFallback(token: String, nextToken: Int, type: String, id: String, videoId: String?, viewer: String?, transient: Boolean) {
        if (!allowed(token) || nextToken <= 0 || type.isEmpty() || id.isEmpty()) return
        activity.runOnUiThread {
            if (!activity.ownsPlaybackPage()) return@runOnUiThread
            if (!PlaybackBus.ownsTransition(nextToken)) return@runOnUiThread
            PlaybackBus.beginFallbackCover("Finding another stream…")?.let { fallbackToken ->
                Phone.pageMessage(resumeFallbackEvent(type, id, videoId, viewer, fallbackToken, transient).toString())
            }
            PlaybackBus.endTransition(nextToken)
        }
    }

    @JavascriptInterface
    fun toast(token: String, text: String) {
        if (!allowed(token)) return
        activity.runOnUiThread { Toast.makeText(activity, text, Toast.LENGTH_LONG).show() }
    }

    /**
     * The phone's question for a torrent with no streaming server: the page's own dialogs sit under
     * the phone app's screens, where nobody sees them. The page hears the answer through
     * __dxbiTv.torrentAnswer: 0 play it on this phone, 1 always do that, 2 cancel.
     */
    @JavascriptInterface
    fun askTorrent(token: String, requestId: Int) {
        if (!allowed(token)) return
        activity.runOnUiThread {
            if (activity.isFinishing || activity.isDestroyed) return@runOnUiThread
            torrentDialog?.dismiss()
            torrentRequestId = requestId
            var answered = false
            val answer = { n: Int ->
                if (!answered) {
                    answered = true
                    activity.js("window.__dxbiTv && window.__dxbiTv.torrentAnswer($requestId, $n)")
                }
            }
            torrentDialog = AlertDialog.Builder(activity, android.R.style.Theme_DeviceDefault_Dialog_Alert)
                .setTitle("Play this torrent on your phone?")
                .setMessage("There's no streaming server, so this phone can download it itself while it plays (it connects to other people sharing the file).\n\nDebrid streams (Real-Debrid, TorBox…) play without this.")
                .setPositiveButton("Play") { _, _ -> answer(0) }
                .setNeutralButton("Always") { _, _ -> answer(1) }
                .setNegativeButton("Cancel") { _, _ -> answer(2) }
                .setOnDismissListener { dialog ->
                    if (torrentDialog === dialog) torrentDialog = null
                    answer(2)
                }
                .show()
        }
    }

    @JavascriptInterface
    fun dismissTorrent(token: String, requestId: Int) {
        if (!allowed(token)) return
        activity.runOnUiThread {
            if (torrentRequestId == requestId) torrentDialog?.dismiss()
        }
    }

    fun dismissDialogs() {
        torrentDialog?.setOnDismissListener(null)
        torrentDialog?.dismiss()
        torrentDialog = null
    }

    /** The phone app's screens: what dxbi-engine.js has to tell them (src/mobile's phone/Engine.kt) */
    @JavascriptInterface
    fun engine(token: String, json: String) {
        if (!allowed(token)) return
        Phone.pageMessage(json)
    }

    /** Looks for streaming servers on the network; the page hears back through __dxbiTv.serversFound */
    @JavascriptInterface
    fun findServers(token: String) {
        if (!allowed(token)) return
        ServerFinder.find { urls ->
            activity.js("window.__dxbiTv && window.__dxbiTv.serversFound && window.__dxbiTv.serversFound(${org.json.JSONArray(urls)})")
        }
    }

    /**
     * Starts playing a torrent on the TV itself (no streaming server needed) and returns the address
     * the player reads it from, or "" when it can't. [json]: { infoHash, fileIdx, trackers[], name }
     */
    @JavascriptInterface
    fun torrentUrl(token: String, json: String): String {
        if (!allowed(token)) return ""
        return try {
            val o = JSONObject(json)
            val trackers = o.optJSONArray("trackers")?.let { a -> (0 until a.length()).map { a.optString(it) }.filter { it.isNotEmpty() } } ?: emptyList()
            TorrentEngine.open(activity.applicationContext, o.getString("infoHash"), o.optInt("fileIdx", -1), trackers, o.optString("name"))
        } catch (_: Exception) {
            ""
        }
    }

    /** The device, for problem reports: model, Android, WebView, memory, the torrent engine's state */
    /**
     * Minutes ahead of UTC on the device's own clock. Android's time zone rules are updated with the
     * system; the WebView's built-in ones can be older (British Columbia's 2026 change put the page
     * an hour behind), so the plugin formats times with this offset.
     */
    @JavascriptInterface
    fun utcOffset(token: String): Int =
        if (!allowed(token)) 0 else java.util.TimeZone.getDefault().getOffset(System.currentTimeMillis()) / 60000

    /** Vera (REV 92): fresh per-transport safe bitrate budget for the stream picker (phone and TV) */
    @JavascriptInterface
    fun veraNetBudget(token: String): String = if (!allowed(token)) "{}" else Phone.netBudget(activity)

    @JavascriptInterface
    fun deviceInfo(token: String): String {
        if (!allowed(token)) return "{}"
        return try {
            val am = activity.getSystemService(Context.ACTIVITY_SERVICE) as android.app.ActivityManager
            val mem = android.app.ActivityManager.MemoryInfo().also { am.getMemoryInfo(it) }
            val webView = try { androidx.webkit.WebViewCompat.getCurrentWebViewPackage(activity)?.let { "${it.packageName} ${it.versionName}" } } catch (_: Exception) { null }
            JSONObject()
                .put("app", BuildConfigVersion.name(activity))
                .put("device", "${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL}")
                .put("android", "${android.os.Build.VERSION.RELEASE} (SDK ${android.os.Build.VERSION.SDK_INT})")
                .put("abis", android.os.Build.SUPPORTED_ABIS.joinToString(","))
                .put("webView", webView ?: "unknown")
                .put("memoryMB", JSONObject().put("total", mem.totalMem / 1048576).put("available", mem.availMem / 1048576).put("low", mem.lowMemory))
                .put("phone", isPhone())
                .put("veraDecoders", veraDecoders())
                .put("torrent", TorrentEngine.status() ?: "idle")
                .toString()
        } catch (e: Exception) {
            JSONObject().put("error", e.message ?: "?").toString()
        }
    }

    // Vera: what this device's own video decoders can play (looked at once). A key it couldn't find out is
    // left out, and the picker then treats those streams as playable
    @Volatile private var veraDecoderInfo: JSONObject? = null

    private fun veraDecoders(): JSONObject = veraDecoderInfo ?: JSONObject().also { info ->
        try {
            val decoders = android.media.MediaCodecList(android.media.MediaCodecList.REGULAR_CODECS).codecInfos.filter { !it.isEncoder }
            fun of(mime: String) = decoders.filter { d -> d.supportedTypes.any { it.equals(mime, ignoreCase = true) } }
            val main10 = setOf(android.media.MediaCodecInfo.CodecProfileLevel.HEVCProfileMain10, android.media.MediaCodecInfo.CodecProfileLevel.HEVCProfileMain10HDR10)
            // (4K needs level 5; the levels' values grow with the level, high tier between main tier's)
            val level5 = android.media.MediaCodecInfo.CodecProfileLevel.HEVCMainTierLevel5
            val hevc4k10 = of("video/hevc").any { d ->
                try {
                    val caps = d.getCapabilitiesForType("video/hevc")
                    caps.profileLevels.any { it.profile in main10 && it.level >= level5 } &&
                        caps.videoCapabilities?.areSizeAndRateSupported(3840, 2160, 24.0) == true
                } catch (_: Exception) { false }
            }
            info.put("dv", of("video/dolby-vision").isNotEmpty())
                .put("hevc4k10", hevc4k10)
                .put("av1", of("video/av01").isNotEmpty())
                .put("vc1", of("video/wvc1").isNotEmpty())
                .put("mpeg2", of("video/mpeg2").isNotEmpty())
        } catch (_: Exception) { /* not known: every stream counts as playable */ }
        veraDecoderInfo = info
    }

    /** A phone or tablet rather than a TV: browsing can turn upright */
    @JavascriptInterface
    fun isPhone(): Boolean {
        val ui = activity.getSystemService(Context.UI_MODE_SERVICE) as android.app.UiModeManager
        return ui.currentModeType != android.content.res.Configuration.UI_MODE_TYPE_TELEVISION &&
            !activity.packageManager.hasSystemFeature(android.content.pm.PackageManager.FEATURE_LEANBACK)
    }

    /** Probes an HTTP/HTTPS stream URL once (Range + redirects) off the WebView thread. */
    @JavascriptInterface
    fun veraProbeStream(token: String, id: String, url: String, headersJson: String, timeoutMs: Int) {
        if (!allowed(token)) return
        val headers = LinkedHashMap<String, String>()
        if (headersJson.isNotBlank()) {
            try {
                val obj = org.json.JSONObject(headersJson)
                val keys = obj.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    val v = obj.optString(k, "")
                    if (v.isNotEmpty()) headers[k] = v
                }
            } catch (_: Throwable) {}
        }
        VeraHttp.probeStreamAsync(url, headers, timeoutMs) { result ->
            activity.js(
                "window.__dxbiTv && window.__dxbiTv.probeDone && window.__dxbiTv.probeDone(" +
                    "${org.json.JSONObject.quote(id)}, ${org.json.JSONObject.quote(result.toJson())})"
            )
        }
    }

    /**
     * Sends one of the plugin's requests from the app instead of the page: Jev's (and the chat models') at OpenRouter,
     * and TheTVDB's (VeraHttp.pageFetchAllowed). From the page each waited on the browser's permission check first,
     * which neither lets it remember: one more trip each time, often longer than the answer (REV 118). The answer comes
     * back through `__dxbiTv.fetchDone`.
     */
    @JavascriptInterface
    fun veraFetch(token: String, id: String, method: String, url: String, headersJson: String, body: String?, timeoutMs: Int) {
        if (!allowed(token)) return
        val headers = LinkedHashMap<String, String>()
        try {
            val obj = org.json.JSONObject(headersJson.ifBlank { "{}" })
            for (k in obj.keys()) obj.optString(k, "").takeIf { it.isNotEmpty() }?.let { headers[k] = it }
        } catch (_: Throwable) {}
        VeraHttp.pageFetchAsync(method, url, headers, body, timeoutMs, id) { status, text ->
            val out = org.json.JSONObject().put("status", status).put("body", text)
            activity.js(
                "window.__dxbiTv && window.__dxbiTv.fetchDone && window.__dxbiTv.fetchDone(" +
                    "${org.json.JSONObject.quote(id)}, ${org.json.JSONObject.quote(out.toString())})"
            )
        }
    }

    /**
     * Calls off the request [veraFetch] sent as [id] (M2): a stream check turned off, its account switched or its
     * deadline passed stops the OpenRouter POST itself, not only the page's wait for it.
     */
    @JavascriptInterface
    fun veraFetchCancel(token: String, id: String) {
        if (!allowed(token)) return
        VeraHttp.cancel(id)
    }

    /** The player looks up skip times itself (the phone build's PhonePlayer), so dxbi-tv.js mustn't: true only
     *  where that player runs, not on every non-TV device (the TV build on a box or tablet has no native lookup) */
    @JavascriptInterface
    fun veraNativeSkips(): Boolean = Phone.nativeSkips(activity)

    @JavascriptInterface
    fun version(): String = BuildConfigVersion.name(activity)

    companion object {
        /** Fresh for every launch; replaces [PLACEHOLDER] in dxbi-tv.js */
        val TOKEN: String = ByteArray(24).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }
        const val PLACEHOLDER = "__DXBI_TV_TOKEN__"
    }
}

internal fun resumeFallbackEvent(type: String, id: String, videoId: String?, viewer: String?, nextToken: Int, transient: Boolean = false): JSONObject =
    JSONObject().put("type", "event").put("event", "VeraResumeFailed")
        .put("args", JSONObject().put("type", type).put("id", id).put("videoId", videoId)
            .put("viewer", viewer).put("nextToken", nextToken).apply { if (transient) put("transient", true) })
