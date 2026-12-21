package com.notdxbi.dxbi.tv

import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.core.content.FileProvider
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import com.notdxbi.dxbi.tv.diagnostics.VeraCrashLog
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp

/**
 * Keeps dx.bi current on the TV:
 *  - the dx.bi plugin updates itself between app releases, like it does on a computer: a newer copy
 *    is fetched in the background and used from the next launch
 *  - a new dx.bi TV release is offered once, and downloaded and installed when wanted
 */
object Updates {
    // The plugin from the latest release, not the main branch: unreleased work never reaches TVs
    private const val REPO = BuildConfig.UPDATE_REPO
    private const val PLUGIN_URL = "https://github.com/$REPO/releases/latest/download/dxbi.plugin.js"
    private const val RELEASES_URL = "https://api.github.com/repos/$REPO/releases/latest"
    private const val BETA_RELEASES_URL = "https://api.github.com/repos/$REPO/releases?per_page=30"
    private val BETA_TAG = Regex("""beta-\d+\.\d+\.\d+\.(\d+)""")
    private const val LATEST_PAGE = "https://github.com/$REPO/releases/latest"
    // A debug build runs the plugin it was built with: a released one fetched over it would hide the work being tested
    private val ENABLED = BuildConfig.SELF_UPDATE
    private const val RECHECK_MS = 6 * 60 * 60 * 1000L
    // each app updates to its own: dxbi-tv.apk or dxbi-mobile.apk
    private const val APK_ASSET = BuildConfig.APK_NAME
    private const val UPDATED_PLUGIN = "dxbi.plugin.js"
    private const val SHA256SUMS_ASSET = "SHA256SUMS.txt"
    internal const val VERA_PINNED_CERT_SHA256 = "5cbc566f325372f47210281ae2b59cab39ebb28b24d2c04428472bb477f323a0"
    internal const val VERA_BETA_PINNED_CERT_SHA256 = "1a7e3697e02f1da6afd30b373d7fb440ae83f7ff5108e2d6908287a20ed4627a"
    private val SAFE_VERSION_RE = Regex("""^[0-9A-Za-z._-]+$""")
    private val SHA256_LINE_RE = Regex("""^\s*([0-9a-fA-F]{64})\s+\*?\.?/?([^\r\n]+?)\s*$""")

    private val http by lazy {
        VeraHttp.newBuilder()
            .followSslRedirects(false)
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .addNetworkInterceptor { chain ->
                val req = chain.request()
                if (!isAllowedUpdateUrl(req.url.toString())) {
                    throw IOException("Blocked untrusted update host: ${req.url.host}")
                }
                chain.proceed(req)
            }
            .build()
    }

    // Vera: releases are in a private repository, read with a read-only token the app carries
    // (assets/vera-update-token, added when the release is signed). Only GitHub's API gets it: GitHub
    // sends the file itself from another host, and OkHttp drops the token when it follows it there.
    private const val VERA_CHECK_MS = 24 * 60 * 60 * 1000L
    private const val BETA_CHECK_MS = 15 * 60 * 1000L
    private const val VERA_PRIVATE = false
    // Separate from VERA_PRIVATE so public app updates never turn on remote dxbi.plugin.js self-updates.
    private const val PLUGIN_SELF_UPDATE = false
    @Volatile internal var veraToken: String? = null

    private fun logWarn(message: String) {
        try {
            Log.w("Updates", message)
        } catch (_: Throwable) {
            // JVM unit tests run without android.util.Log mocked
        }
    }

    private fun readToken(context: Context): String? = try {
        context.assets.open("vera-update-token").bufferedReader().use { it.readText().trim() }.ifEmpty { null }
    } catch (_: Exception) { null }

    private fun veraAuth(builder: Request.Builder, url: String): Request.Builder {
        val token = veraToken
        val parsed = url.toHttpUrlOrNull()
        if (token != null && parsed != null && parsed.scheme.equals("https", ignoreCase = true) && parsed.host.equals("api.github.com", ignoreCase = true)) {
            builder.header("Authorization", "Bearer $token")
        }
        return builder
    }

    internal fun isAllowedUpdateUrl(url: String): Boolean {
        val parsed = url.trim().toHttpUrlOrNull() ?: return false
        if (!parsed.scheme.equals("https", ignoreCase = true)) return false
        val host = parsed.host.lowercase(Locale.US)
        return host == "api.github.com" ||
            host == "github.com" ||
            host == "objects.githubusercontent.com" ||
            host == "release-assets.githubusercontent.com" ||
            (host.endsWith(".githubusercontent.com") && host.length > ".githubusercontent.com".length && !host.startsWith("."))
    }

    internal fun sanitizeVersion(version: String): String? {
        val trimmed = version.trim()
        if (trimmed.isEmpty() || trimmed.length > 64) return null
        if (!SAFE_VERSION_RE.matches(trimmed)) return null
        if (trimmed.contains("..") || trimmed.startsWith(".") || trimmed.startsWith("-")) return null
        return trimmed
    }

    internal fun parseSha256ForAsset(sumsText: String, assetName: String): String? {
        val wanted = assetName.trim()
        if (wanted.isEmpty()) return null
        for (line in sumsText.lineSequence()) {
            val match = SHA256_LINE_RE.matchEntire(line) ?: continue
            val hash = match.groupValues[1].lowercase(Locale.US)
            val file = match.groupValues[2].trim().removePrefix("./")
            if (file == wanted) return hash
        }
        return null
    }

    internal fun sha256Hex(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buf = ByteArray(8192)
            while (true) {
                val read = input.read(buf)
                if (read <= 0) break
                digest.update(buf, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    internal fun certSha256Hex(certBytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(certBytes).joinToString("") { "%02x".format(it) }

    internal fun isTrustedSigningCerts(
        archiveCertSha256s: Set<String>,
        installedCertSha256s: Set<String>,
        isDebugBuild: Boolean = BuildConfig.DEBUG,
        updateRepo: String = REPO,
        isBetaBuild: Boolean = BuildConfig.IS_BETA,
    ): Boolean {
        val archive = archiveCertSha256s.map { it.lowercase(Locale.US) }.toSet()
        val installed = installedCertSha256s.map { it.lowercase(Locale.US) }.toSet()
        if (archive.isEmpty() || installed.isEmpty()) return false
        if (archive != installed) return false
        if (!isDebugBuild && updateRepo.equals("Oldales/vera", ignoreCase = true)) {
            val expectedPin = if (isBetaBuild) VERA_BETA_PINNED_CERT_SHA256 else VERA_PINNED_CERT_SHA256
            return archive.contains(expectedPin)
        }
        return true
    }

    /**
     * Runs an OkHttp request with the bundled private-repo token when applicable; if GitHub answers
     * HTTP 401/403 (e.g. token revoked after repository goes public), retries once without Authorization.
     */
    private fun executeWithAuthFallback(
        client: OkHttpClient = http,
        buildRequest: (withAuth: Boolean) -> Request.Builder,
    ): okhttp3.Response {
        val firstReq = buildRequest(true).build()
        val firstRes = client.newCall(firstReq).execute()
        if ((firstRes.code == 401 || firstRes.code == 403) && firstReq.header("Authorization") != null) {
            firstRes.close()
            logWarn("GitHub returned HTTP ${firstRes.code} with token; retrying unauthenticated")
            return client.newCall(buildRequest(false).build()).execute()
        }
        return firstRes
    }

    /** The plugin to run: the bundled one, or a newer one fetched earlier */
    fun pluginSource(context: Context): String {
        val bundled = context.assets.open("dxbi.plugin.js").bufferedReader().use { it.readText() }
        val updated = File(context.filesDir, UPDATED_PLUGIN)
        if (updated.exists()) {
            val text = updated.readText()
            if (isNewer(version(text), version(bundled))) return text
            updated.delete() // the app itself has caught up
        }
        return bundled
    }

    /** Cheap cache-busting token for the active plugin script (no full file read on Main thread). */
    fun pluginVersionKey(context: Context): String {
        val updated = File(context.filesDir, UPDATED_PLUGIN)
        val extra = if (updated.isFile) "-${updated.length()}-${updated.lastModified()}" else ""
        return "${BuildConfig.VERSION_CODE}-${BuildConfig.VERSION_NAME}$extra"
    }

    private fun readHeaderPrefix(stream: java.io.InputStream, maxBytes: Int = 2048): String = stream.use { s ->
        val buf = ByteArray(maxBytes)
        var total = 0
        while (total < maxBytes) {
            val n = s.read(buf, total, maxBytes - total)
            if (n <= 0) break
            total += n
        }
        String(buf, 0, total, Charsets.UTF_8)
    }

    /** Streams [pluginSource] wrapped in the same StremioEnhancedAPI scope without holding extra full-file String copies. */
    fun wrappedPluginStream(context: Context): java.io.InputStream? {
        val rawStream: java.io.InputStream = run {
            val updated = File(context.filesDir, UPDATED_PLUGIN)
            if (updated.exists()) {
                val bundledHeader = readHeaderPrefix(context.assets.open("dxbi.plugin.js"))
                val updatedHeader = readHeaderPrefix(updated.inputStream())
                if (isNewer(version(updatedHeader), version(bundledHeader))) {
                    updated.inputStream()
                } else {
                    updated.delete()
                    context.assets.open("dxbi.plugin.js")
                }
            } else {
                context.assets.open("dxbi.plugin.js")
            }
        }
        // (REV 189: all on the plugin's first line, no line break, so an error's stack line is the plugin's own line)
        val prefix = (
            "(function () { " +
                "if (window.__veraPluginLoaded) return; " +
                "window.__veraPluginLoaded = true; " +
                "const StremioEnhancedAPI = { " +
                "logger: { " +
                "info: (m) => window.StremioEnhancedAPI.info(\"dxbi\", m), " +
                "warn: (m) => window.StremioEnhancedAPI.warn(\"dxbi\", m), " +
                "error: (m) => window.StremioEnhancedAPI.error(\"dxbi\", m), " +
                "}, " +
                "getSetting: (key) => window.StremioEnhancedAPI.getSetting(\"dxbi\", key), " +
                "getSettings: () => window.StremioEnhancedAPI.getSettings(\"dxbi\"), " +
                "saveSetting: (key, value) => window.StremioEnhancedAPI.saveSetting(\"dxbi\", key, value), " +
                "registerSettings: (schema) => window.StremioEnhancedAPI.registerSettings(\"dxbi\", schema), " +
                "onSettingsSaved: (cb) => window.StremioEnhancedAPI.onSettingsSaved(\"dxbi\", cb), " +
                "showAlert: window.StremioEnhancedAPI.showAlert, " +
                "showPrompt: (t, m, d) => window.StremioEnhancedAPI.showPrompt(\"dxbi\", t, m, d), " +
                "}; " +
                "try { "
            ).toByteArray(Charsets.UTF_8)
        val suffix = (
            "\n  } catch (err) {\n" +
                "    console.error(\"[dx.bi TV] plugin crashed\", err);\n" +
                "  }\n" +
                "})();\n" +
                "//# sourceURL=dxbi.plugin.js\n"
            ).toByteArray(Charsets.UTF_8)
        return java.io.SequenceInputStream(
            java.util.Collections.enumeration(listOf(prefix.inputStream(), rawStream, suffix.inputStream())),
        )
    }

    fun checkPlugin(context: Context) = thread(name = "dxbi-plugin-update") {
        // Vera: the plugin comes with the app, so it never fetches one
        if (!ENABLED || !PLUGIN_SELF_UPDATE) return@thread
        try {
            val text = get(PLUGIN_URL) ?: return@thread
            if (!text.contains("@name dx.bi") && !text.contains("@name Vera")) return@thread
            if (isNewer(version(text), version(pluginSource(context)))) {
                // Written next to it and swapped in whole: a half-written copy (power cut, app closed)
                // would otherwise keep its new version number and be loaded, and never fetched again
                val partial = File(context.filesDir, "$UPDATED_PLUGIN.download")
                partial.writeText(text)
                if (!partial.renameTo(File(context.filesDir, UPDATED_PLUGIN))) partial.delete()
            }
        } catch (_: Exception) { /* offline: try again next launch */ }
    }

    /** A TV app is rarely closed: it comes back from Home for days, so look again when it does */
    fun onResume(activity: MainActivity) {
        if (awaitingExternalInstall) {
            awaitingExternalInstall = false
            Phone.updatePhase(Phase.Available)
        }
        pendingInstall?.let { retry ->
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || activity.packageManager.canRequestPackageInstalls()) {
                pendingInstall = null
                retry(activity)
            }
        }
        val recheckMs = if (BuildConfig.IS_BETA) BETA_CHECK_MS else RECHECK_MS
        if (lastCheck != 0L && System.currentTimeMillis() - lastCheck >= recheckMs) {
            checkPlugin(activity)
            checkApp(activity)
        }
    }

    @Volatile private var lastCheck = 0L
    @Volatile private var offering = false
    @Volatile private var offeredRelease: Latest? = null
    @Volatile private var awaitingExternalInstall = false
    private var pendingInstall: ((MainActivity) -> Unit)? = null

    internal data class Latest(
        val version: String,
        val url: String,
        val size: Long,
        val assetName: String? = null,
        val sha256SumsUrl: String? = null,
        val notes: String? = null,
        val releasePageUrl: String? = null,
    )

    sealed class Phase {
        data object Available : Phase()
        data object NeedsPermission : Phase()
        data class Downloading(val downloadedBytes: Long, val totalBytes: Long) : Phase()
        data object Verifying : Phase()
        data object Installing : Phase()
        data class Failed(val message: String) : Phase()
    }

    internal fun findSha256SumsUrl(assets: JSONArray): String? =
        (0 until assets.length())
            .mapNotNull { assets.optJSONObject(it) }
            .firstOrNull {
                it.optString("name") == SHA256SUMS_ASSET &&
                    it.optString("state", "uploaded") == "uploaded"
            }
            ?.optString("url")
            ?.takeIf { isAllowedUpdateUrl(it) }

    /**
     * Picks the best uploaded release APK for this device's ABI preference order
     * (`<prefix>-arm64-v8a.apk`, `<prefix>-armeabi-v7a.apk`), falling back to the universal `baseName` APK.
     */
    internal fun pickAsset(
        assets: JSONArray,
        baseName: String = APK_ASSET,
        supportedAbis: Array<String>? = Build.SUPPORTED_ABIS,
    ): JSONObject? {
        val uploaded = (0 until assets.length())
            .mapNotNull { assets.optJSONObject(it) }
            .filter { it.optString("state", "uploaded") == "uploaded" }
        val abis = (supportedAbis ?: emptyArray())
            .filter { it == "arm64-v8a" || it == "armeabi-v7a" }
            .distinct()
        val prefix = baseName.removeSuffix(".apk")
        for (abi in abis) {
            val wanted = "$prefix-$abi.apk"
            uploaded.firstOrNull { it.optString("name") == wanted }?.let { return it }
        }
        return uploaded.firstOrNull { it.optString("name") == baseName }
    }

    internal fun fromApi(client: OkHttpClient = http): Latest? {
        synchronized(veraLock) {
            lastApiCode = null
            lastApiError = null
        }
        if (VERA_PRIVATE && veraToken == null) {
            synchronized(veraLock) { lastApiCode = -1 }
            logWarn("Missing vera-update-token asset for private update check")
            return null
        }
        if (BuildConfig.IS_BETA) {
            val list = org.json.JSONArray(get(BETA_RELEASES_URL, client) ?: return null)
            // (runs on different branches can publish out of order: highest build with an uploaded APK wins)
            val best = (0 until list.length()).asSequence().mapNotNull { i ->
                val r = list.getJSONObject(i)
                val build = BETA_TAG.matchEntire(r.optString("tag_name"))?.groupValues?.get(1)?.toIntOrNull()
                if (build == null || !r.optBoolean("prerelease") || r.optBoolean("draft")) return@mapNotNull null
                val version = sanitizeVersion(r.optString("tag_name").removePrefix("beta-")) ?: return@mapNotNull null
                val assets = r.optJSONArray("assets") ?: return@mapNotNull null
                val asset = pickAsset(assets) ?: return@mapNotNull null
                val assetUrl = asset.optString("url").takeIf { isAllowedUpdateUrl(it) } ?: return@mapNotNull null
                val latest = Latest(
                    version = version,
                    url = assetUrl,
                    size = asset.optLong("size", -1),
                    assetName = asset.optString("name").ifEmpty { null },
                    sha256SumsUrl = findSha256SumsUrl(assets),
                    notes = r.optString("body").trim().ifEmpty { null },
                    releasePageUrl = r.optString("html_url").takeIf { isAllowedUpdateUrl(it) },
                )
                build to latest
            }.maxByOrNull { it.first } ?: return null
            return best.second
        }
        val release = JSONObject(get(RELEASES_URL, client) ?: return null)
        val version = sanitizeVersion(release.optString("tag_name").removePrefix("v")) ?: return null
        val assets = release.optJSONArray("assets") ?: return null
        // (only once GitHub has the whole file: an asset still uploading is listed too)
        val asset = pickAsset(assets) ?: return null
        val assetUrl = asset.optString("url").takeIf { isAllowedUpdateUrl(it) } ?: return null
        return Latest(
            version = version,
            url = assetUrl,
            size = asset.optLong("size", -1),
            assetName = asset.optString("name").ifEmpty { null },
            sha256SumsUrl = findSha256SumsUrl(assets),
            notes = release.optString("body").trim().ifEmpty { null },
            releasePageUrl = release.optString("html_url").takeIf { isAllowedUpdateUrl(it) },
        )
    }

    /** GitHub's API allows few checks per home connection. The releases page has no such limit: it redirects to the latest tag */
    internal fun fromPage(client: OkHttpClient = http): Latest? {
        if (BuildConfig.IS_BETA) return null
        val tag = client.newCall(Request.Builder().url(LATEST_PAGE).head().build()).execute().use {
            if (it.isSuccessful && it.request.url.scheme == "https" && it.request.url.host == "github.com" &&
                it.request.url.encodedPath.startsWith("/$REPO/releases/tag/")
            ) it.request.url.pathSegments.lastOrNull() else null
        }
        val version = tag?.takeIf { it.startsWith("v") }?.removePrefix("v")?.let(::sanitizeVersion) ?: return null
        // That release's own copy (just after a release, "latest" can differ from page to file), once attached
        val url = "https://github.com/$REPO/releases/download/$tag/$APK_ASSET"
        if (!isAllowedUpdateUrl(url)) return null
        val found = client.newCall(Request.Builder().url(url).head().build()).execute().use { it.isSuccessful }
        val sumsUrl = "https://github.com/$REPO/releases/download/$tag/$SHA256SUMS_ASSET"
        val pageUrl = "https://github.com/$REPO/releases/tag/$tag".takeIf { isAllowedUpdateUrl(it) }
        return if (found) Latest(version, url, -1, APK_ASSET, sumsUrl, releasePageUrl = pageUrl) else null
    }

    // Vera: veraAsked = "Check for updates" was pressed: no daily wait or skipped version, and it says what
    // it found. One look at a time: a press while another look runs waits for it, then looks itself (so it
    // always gets its own answer); an automatic look skips when one runs, and never offers again a version
    // already offered since the app started (two looks finishing apart offered the same update twice)
    private val veraLock = Object()
    private var veraRunning = false
    @Volatile private var veraOffered: String? = null
    @Volatile private var lastApiCode: Int? = null
    @Volatile private var lastApiError: String? = null

    fun checkApp(activity: MainActivity, veraAsked: Boolean = false) = thread(name = "dxbi-app-update") {
        synchronized(veraLock) {
            if (veraRunning && !veraAsked) return@thread
            while (veraRunning) veraLock.wait()
            veraRunning = true
        }
        try {
            veraCheckApp(activity) { veraAsked }
        } finally {
            synchronized(veraLock) {
                veraRunning = false
                veraLock.notifyAll()
            }
        }
    }

    private fun veraCheckApp(activity: MainActivity, asked: () -> Boolean) {
        fun veraSay(text: String) {
            if (asked()) activity.runOnUiThread { Phone.updateNotice(activity, text) }
        }
        if (downloading.get()) {
            if (asked()) {
                if (!Phone.reopenUpdate()) {
                    activity.runOnUiThread {
                        Toast.makeText(activity, "The update is already downloading…", Toast.LENGTH_SHORT).show()
                    }
                }
            }
            return
        }
        if (offering) {
            if (asked()) {
                if (Phone.reopenUpdate()) return
                offering = false
            } else {
                return
            }
        }
        if (!ENABLED) { veraSay("This build doesn't update itself."); return }
        lastCheck = System.currentTimeMillis()
        val prefs = activity.getSharedPreferences("updates", Context.MODE_PRIVATE)
        // Vera: looks for a new release at most once a day (every 15 minutes on Vera Beta); a failed look tries next start
        val since = System.currentTimeMillis() - prefs.getLong("veraLastCheck", 0L)
        val checkMs = if (BuildConfig.IS_BETA) BETA_CHECK_MS else VERA_CHECK_MS
        if (!asked() && since in 0 until checkMs) return
        veraSay("Looking for an update…")
        if (veraToken == null) veraToken = readToken(activity)
        try {
            val found = try { fromApi() } catch (e: Exception) { synchronized(veraLock) { lastApiError = e.javaClass.simpleName }; null } ?: fromPage()
                ?: run { VeraCrashLog.record(activity, "update", "noRelease", lastApiError, lastApiCode); veraSay("Couldn't check for updates right now. Try again in a moment."); return }
            prefs.edit().putLong("veraLastCheck", System.currentTimeMillis()).apply()
            val latest = found.version
            val current = BuildConfigVersion.name(activity)
            if (!isNewer(latest, current)) { veraSay("You have the latest: Vera $current"); return }
            if (!asked() && prefs.getString("skipped", null) == latest) return
            if (!asked() && veraOffered == latest) return
            activity.runOnUiThread {
                if (activity.isFinishing || offering || (!asked() && veraOffered == latest)) return@runOnUiThread
                offering = true
                veraOffered = latest
                offeredRelease = found
                if (Phone.offerUpdate(activity, current, found)) return@runOnUiThread
                val dialog = AlertDialog.Builder(activity)
                    .setTitle("Update available")
                    .setMessage("$current → $latest")
                    .setPositiveButton("Update now") { _, _ -> download(activity, found.url, found.size, latest) }
                    .setNegativeButton("Not now", null)
                    .setOnDismissListener { offering = false }
                    .show()
                // Android selects the first button on a remote: OK must never mean Skip
                dialog.getButton(AlertDialog.BUTTON_POSITIVE)?.requestFocus()
            }
        } catch (e: Exception) {
            VeraCrashLog.record(activity, "update", "check", e.javaClass.simpleName)
            veraSay("Couldn't check for updates right now. Try again in a moment.")
        }
    }

    internal fun startDownload(activity: MainActivity) {
        val release = offeredRelease ?: return
        download(activity, release.url, release.size, release.version, fromPhoneSheet = true)
    }

    internal fun openInstallPermissionSettings(activity: MainActivity) {
        val release = offeredRelease ?: return
        pendingInstall = {
            Phone.reopenUpdate()
            download(it, release.url, release.size, release.version, fromPhoneSheet = true)
        }
        try {
            activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}")))
            Phone.updateNotice(activity, "Allow Vera to install apps, then come back")
        } catch (_: Exception) {
            pendingInstall = null
            Phone.updateNotice(activity, "Allow Vera to install apps in Settings, then come back")
        }
    }

    internal fun dismissOffer() {
        pendingInstall = null
        awaitingExternalInstall = false
        if (!downloading.get()) offering = false
    }

    internal fun skipOfferedVersion(activity: MainActivity) {
        val version = offeredRelease?.version ?: return
        pendingInstall = null
        awaitingExternalInstall = false
        activity.getSharedPreferences("updates", Context.MODE_PRIVATE)
            .edit()
            .putString("skipped", version)
            .apply()
        if (!downloading.get()) offering = false
        Phone.updateNotice(activity, "Skipped Vera $version")
    }

    private val downloading = java.util.concurrent.atomic.AtomicBoolean(false)

    private fun download(
        activity: MainActivity,
        url: String,
        size: Long,
        version: String,
        fromPhoneSheet: Boolean = false,
    ) {
        if (!isAllowedUpdateUrl(url)) {
            if (fromPhoneSheet) Phone.updatePhase(Phase.Failed("The update address isn't trusted."))
            else Toast.makeText(activity, "Blocked untrusted update address", Toast.LENGTH_LONG).show()
            return
        }
        val safeVersion = sanitizeVersion(version)
        if (safeVersion == null) {
            if (fromPhoneSheet) Phone.updatePhase(Phase.Failed("The update version couldn't be verified."))
            else Toast.makeText(activity, "Invalid update version", Toast.LENGTH_LONG).show()
            return
        }
        // Android only installs apps from dx.bi once it's allowed to ("Install unknown apps")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !activity.packageManager.canRequestPackageInstalls()) {
            if (fromPhoneSheet) {
                // Only arm pendingInstall when the user explicitly taps Open Settings.
                Phone.updatePhase(Phase.NeedsPermission)
                return
            }
            // It carries on by itself when they come back from that screen having allowed it
            pendingInstall = { download(it, url, size, version, fromPhoneSheet = false) }
            try {
                activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}")))
                Toast.makeText(activity, "Allow Vera to install apps, then come back", Toast.LENGTH_LONG).show()
            } catch (_: Exception) {
                // Some TVs (Fire OS among them) have no such screen to open directly
                Toast.makeText(activity, "Allow Vera to install apps in the TV's settings (on Fire TV: My Fire TV → Developer options → Install unknown apps), then come back", Toast.LENGTH_LONG).show()
            }
            return
        }
        // One download at a time: pressing Update twice had two downloads writing the same file, and
        // Android then said "There was a problem parsing the package"
        if (!downloading.compareAndSet(false, true)) {
            if (!fromPhoneSheet) Toast.makeText(activity, "The update is already downloading…", Toast.LENGTH_SHORT).show()
            return
        }
        val releaseMeta = offeredRelease?.takeIf { it.url == url && it.version == version }
        if (fromPhoneSheet) Phone.updatePhase(Phase.Downloading(0L, size))
        else Toast.makeText(activity, "Downloading the update…", Toast.LENGTH_SHORT).show()
        thread(name = "dxbi-apk-download") {
            var released = false
            fun releaseDownloadGuard() {
                if (!released) {
                    released = true
                    downloading.set(false)
                }
            }
            try {
                val dir = File(activity.cacheDir, "updates").apply { deleteRecursively(); mkdirs() }
                val apk = File(dir, "dxbi-tv-$safeVersion.apk")
                if (apk.canonicalFile.parentFile != dir.canonicalFile) {
                    throw IllegalStateException("the update path is invalid")
                }
                val requireSha256 = !BuildConfig.IS_BETA && REPO.equals("Oldales/vera", ignoreCase = true)
                val expectedSha256 = resolveExpectedSha256(releaseMeta, requireSha256)
                // A download cut short (slow Wi-Fi, the TV sleeping) is tried again before giving up
                var problem: String? = null
                for (attempt in 1..3) {
                    problem = fetchApk(
                        url, apk, size, safeVersion, expectedSha256, activity,
                        onProgress = if (fromPhoneSheet) ({ got, total -> Phone.updatePhase(Phase.Downloading(got, total)) }) else null,
                        onVerifying = if (fromPhoneSheet) ({ Phone.updatePhase(Phase.Verifying) }) else null,
                    )
                    if (problem == null) break
                }
                if (problem != null) throw IllegalStateException(problem)
                if (fromPhoneSheet) Phone.updatePhase(Phase.Verifying)
                if (!verifyApkPackage(activity, apk.path, safeVersion)) {
                    apk.delete()
                    throw IllegalStateException("the downloaded update failed signature verification")
                }
                if (fromPhoneSheet) Phone.updatePhase(Phase.Installing)
                // Release before handing off to Android's installer so a synchronous failure or cancel can retry immediately.
                releaseDownloadGuard()
                install(activity, apk, fromPhoneSheet)
            } catch (e: Exception) {
                releaseDownloadGuard()
                VeraCrashLog.record(activity, "update", "download", e.javaClass.simpleName)
                if (fromPhoneSheet) {
                    Phone.updatePhase(Phase.Failed(e.message ?: "Couldn't download the update."))
                } else {
                    activity.runOnUiThread {
                        if (activity.isFinishing) return@runOnUiThread
                        AlertDialog.Builder(activity)
                            .setTitle("The update didn't download")
                            .setMessage("${e.message}\n\nTry again later, or install it with the Downloader app from:\ngithub.com/$REPO/releases/latest/download/$APK_ASSET")
                            .setPositiveButton("OK", null)
                            .show()
                    }
                }
            } finally {
                releaseDownloadGuard()
            }
        }
    }

    internal fun resolveExpectedSha256(
        releaseMeta: Latest?,
        requireSha256: Boolean,
        client: OkHttpClient = http,
    ): String? {
        val sumsUrl = releaseMeta?.sha256SumsUrl
        val assetName = releaseMeta?.assetName
        if (sumsUrl == null || assetName.isNullOrBlank()) {
            if (requireSha256) throw IllegalStateException("the release is missing $SHA256SUMS_ASSET")
            return null
        }
        if (!isAllowedUpdateUrl(sumsUrl)) {
            throw IllegalStateException("the checksum address isn't trusted")
        }
        val text = fetchAssetText(sumsUrl, client)
        if (text == null) {
            if (requireSha256 || sumsUrl.toHttpUrlOrNull()?.host.equals("api.github.com", ignoreCase = true)) {
                throw IllegalStateException("couldn't download $SHA256SUMS_ASSET")
            }
            return null
        }
        return parseSha256ForAsset(text, assetName)
            ?: throw IllegalStateException("the update wasn't listed in $SHA256SUMS_ASSET")
    }

    internal fun fetchAssetText(url: String, client: OkHttpClient = http): String? {
        if (!isAllowedUpdateUrl(url)) return null
        val isApiAsset = url.toHttpUrlOrNull()?.host.equals("api.github.com", ignoreCase = true)
        return executeWithAuthFallback(client) { withAuth ->
            val b = Request.Builder().url(url).header("User-Agent", "dxbi-tv")
            if (isApiAsset) b.header("Accept", "application/octet-stream")
            if (withAuth) veraAuth(b, url) else b
        }.use { r ->
            if (r.isSuccessful) r.body?.string() else null
        }
    }

    private fun signingCertSha256s(info: PackageInfo): Set<String> {
        val signatures = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val signingInfo = info.signingInfo
            if (signingInfo == null) null
            else if (signingInfo.hasMultipleSigners()) signingInfo.apkContentsSigners
            else signingInfo.signingCertificateHistory
        } else {
            @Suppress("DEPRECATION")
            info.signatures
        } ?: return emptySet()
        return signatures.map { certSha256Hex(it.toByteArray()) }.toSet()
    }

    private fun readArchivePackageInfo(context: Context, path: String): PackageInfo? {
        val pm = context.packageManager
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.getPackageArchiveInfo(path, PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES.toLong()))
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            @Suppress("DEPRECATION")
            pm.getPackageArchiveInfo(path, PackageManager.GET_SIGNING_CERTIFICATES)
        } else {
            @Suppress("DEPRECATION")
            pm.getPackageArchiveInfo(path, PackageManager.GET_SIGNATURES)
        }
    }

    private fun installedSigningCertSha256s(context: Context): Set<String> {
        val pm = context.packageManager
        val info = try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(context.packageName, PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES.toLong()))
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(context.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(context.packageName, PackageManager.GET_SIGNATURES)
            }
        } catch (_: Exception) {
            return emptySet()
        }
        return signingCertSha256s(info)
    }

    private fun verifyApkPackage(activity: MainActivity, path: String, version: String): Boolean {
        val info = readArchivePackageInfo(activity, path) ?: return false
        if (info.packageName != activity.packageName || info.versionName != version) return false
        return isTrustedSigningCerts(signingCertSha256s(info), installedSigningCertSha256s(activity))
    }

    /** Hands the downloaded update to Android's installer (the phone app installs it itself where it can: its Phone.install) */
    private fun install(activity: MainActivity, apk: File, fromPhoneSheet: Boolean = false) {
        if (Phone.install(activity, apk)) return
        if (fromPhoneSheet) awaitingExternalInstall = true
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.updates", apk)
        activity.runOnUiThread {
            if (activity.isFinishing) {
                awaitingExternalInstall = false
                return@runOnUiThread
            }
            try {
                activity.startActivity(Intent(Intent.ACTION_VIEW)
                    .setDataAndType(uri, "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK))
            } catch (_: Exception) {
                awaitingExternalInstall = false
                if (fromPhoneSheet) {
                    Phone.updatePhase(Phase.Failed("Couldn't open Android's app installer."))
                } else {
                    Toast.makeText(activity, "Couldn't open Android's app installer.", Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    /**
     * Downloads the APK and makes sure Android will be able to install it: every byte there, and a
     * readable dx.bi package of the version expected. Returns null when it's good, else what's wrong.
     */
    private fun fetchApk(
        url: String,
        apk: File,
        size: Long,
        version: String,
        expectedSha256: String?,
        activity: MainActivity,
        onProgress: ((downloadedBytes: Long, totalBytes: Long) -> Unit)? = null,
        onVerifying: (() -> Unit)? = null,
    ): String? =
        fetchApkWith(url, apk, size, version, http, expectedSha256, onProgress, onVerifying) { path ->
            verifyApkPackage(activity, path, version)
        }

    internal fun fetchApkWith(
        url: String,
        apk: File,
        size: Long,
        version: String,
        client: OkHttpClient = http,
        expectedSha256: String? = null,
        onProgress: ((downloadedBytes: Long, totalBytes: Long) -> Unit)? = null,
        onVerifying: (() -> Unit)? = null,
        isValidApk: (String) -> Boolean,
    ): String? {
        if (!isAllowedUpdateUrl(url)) return "the update address isn't trusted"
        val partial = File(apk.parentFile, apk.name + ".part")
        try {
            executeWithAuthFallback(client) { withAuth ->
                val b = Request.Builder().url(url).header("Accept", "application/octet-stream")
                if (withAuth) veraAuth(b, url) else b
            }.use { response ->
                if (!response.isSuccessful) return "the server answered ${response.code}"
                if (!isAllowedUpdateUrl(response.request.url.toString())) {
                    return "the update redirect address isn't trusted"
                }
                val body = response.body ?: return "the server sent an empty update"
                val total = if (size > 0) size else body.contentLength()
                onProgress?.invoke(0L, total)
                partial.outputStream().use { out ->
                    val input = body.byteStream()
                    val buf = ByteArray(8192)
                    var downloaded = 0L
                    var lastReportedBytes = 0L
                    var lastReportedMs = System.nanoTime() / 1_000_000L
                    while (true) {
                        val read = input.read(buf)
                        if (read <= 0) break
                        out.write(buf, 0, read)
                        downloaded += read
                        if (onProgress != null) {
                            val nowMs = System.nanoTime() / 1_000_000L
                            if (downloaded - lastReportedBytes >= 65_536L || nowMs - lastReportedMs >= 60L) {
                                lastReportedBytes = downloaded
                                lastReportedMs = nowMs
                                onProgress(downloaded, total)
                            }
                        }
                    }
                    onProgress?.invoke(downloaded, total)
                }
            }
        } catch (e: Exception) {
            partial.delete()
            return "the download was interrupted (${e.message ?: e.javaClass.simpleName})"
        }
        if (size > 0 && partial.length() != size) {
            val got = partial.length()
            partial.delete()
            return "the download was incomplete ($got of $size bytes)"
        }
        onVerifying?.invoke()
        if (expectedSha256 != null) {
            val actualSha256 = sha256Hex(partial)
            if (!MessageDigest.isEqual(actualSha256.toByteArray(Charsets.US_ASCII), expectedSha256.lowercase(Locale.US).toByteArray(Charsets.US_ASCII))) {
                partial.delete()
                return "the downloaded update failed checksum verification"
            }
        }
        if (!isValidApk(partial.path)) {
            partial.delete()
            return "the downloaded file isn't a Vera $version app"
        }
        apk.delete()
        if (!partial.renameTo(apk)) return "the update couldn't be saved"
        return null
    }

    internal fun get(url: String, client: OkHttpClient = http): String? {
        if (!isAllowedUpdateUrl(url)) {
            logWarn("Blocked untrusted update URL")
            return null
        }
        return executeWithAuthFallback(client) { withAuth ->
            val b = Request.Builder().url(url).header("User-Agent", "dxbi-tv")
            if (withAuth) veraAuth(b, url) else b
        }.use { r ->
            synchronized(veraLock) { lastApiCode = r.code }
            if (r.isSuccessful) r.body?.string() else {
                logWarn("Update check HTTP ${r.code}")
                null
            }
        }
    }

    private fun version(source: String): String = Regex("""@version\s+([\d.]+)""").find(source)?.groupValues?.get(1) ?: "0"

    fun isNewer(candidate: String, current: String): Boolean {
        if (BuildConfig.IS_BETA && candidate.count { it == '.' } == 3 && current.count { it == '.' } == 3) {
            return (candidate.substringAfterLast('.').toIntOrNull() ?: 0) > (current.substringAfterLast('.').toIntOrNull() ?: 0)
        }
        val a = candidate.split(".").map { it.toIntOrNull() ?: 0 }
        val b = current.split(".").map { it.toIntOrNull() ?: 0 }
        for (i in 0 until maxOf(a.size, b.size)) {
            val x = a.getOrElse(i) { 0 }
            val y = b.getOrElse(i) { 0 }
            if (x != y) return x > y
        }
        return false
    }
}

