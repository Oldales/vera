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
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUpdatePrompt
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.io.InputStream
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
    private const val BETA_RELEASES_URL = "https://api.github.com/repos/$REPO/releases?per_page=100"
    private val BETA_TAG = Regex("""beta-\d+\.\d+\.\d+\.(\d+)""")
    internal const val MAX_BETA_RELEASE_PAGES = 2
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
    private const val BETA_COLD_CHECK_MS = 2 * 60 * 1000L
    private const val BETA_CHECK_MS = 5 * 60 * 1000L
    private const val PREF_AVAILABLE_VERSION = "veraAvailableVersion"
    private const val PREF_PENDING_SESSION_ID = "veraPendingSessionId"
    private const val PREF_PENDING_TARGET_VERSION = "veraPendingTargetVersion"
    private const val PREF_PENDING_RELAUNCH_DONE = "veraPendingRelaunchDone"
    private const val PREF_WHATS_NEW_SEEN = "veraWhatsNewSeen"
    private const val PREF_WHATS_NEW_SEEN_BETA = "veraWhatsNewSeenBeta"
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

    /**
     * Only this repo's releases: its API (`/repos/<repo>/releases…`), its release pages and downloads
     * (`github.com/<repo>/releases/…`), and the host GitHub sends release files from
     * (`release-assets.githubusercontent.com/github-production-release-asset/…`, checked 2026-12-21 for both
     * the API asset URL and `releases/download/…`). Every redirect is checked against it too.
     */
    internal fun isAllowedUpdateUrl(url: String, repo: String = REPO): Boolean {
        val parsed = url.trim().toHttpUrlOrNull() ?: return false
        if (!parsed.scheme.equals("https", ignoreCase = true) || parsed.port != 443) return false
        val repoParts = repo.split("/")
        if (repoParts.size != 2 || repoParts.any { it.isEmpty() }) return false
        val seg = parsed.pathSegments
        fun repoAt(i: Int) = seg.size > i + 1 &&
            seg[i].equals(repoParts[0], ignoreCase = true) && seg[i + 1].equals(repoParts[1], ignoreCase = true)
        return when (parsed.host.lowercase(Locale.US)) {
            "api.github.com" -> seg.size >= 4 && seg[0] == "repos" && repoAt(1) && seg[3] == "releases"
            "github.com" -> seg.size >= 4 && repoAt(0) && seg[2] == "releases" && seg[3].isNotEmpty()
            "release-assets.githubusercontent.com" ->
                seg.size >= 2 && seg[0] == "github-production-release-asset" && seg[1].isNotEmpty()
            else -> false
        }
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

    internal fun autoCheckCooldownMs(isBeta: Boolean, isColdStart: Boolean): Long =
        if (isBeta) (if (isColdStart) BETA_COLD_CHECK_MS else BETA_CHECK_MS) else VERA_CHECK_MS

    /** Matches `vera/proofs/UpdateSheetSpec.lean` (`shouldAutoCheck`). */
    internal fun shouldRunAutoCheck(
        nowMs: Long,
        lastPersistedMs: Long,
        isBeta: Boolean,
        isColdStart: Boolean,
    ): Boolean {
        if (lastPersistedMs <= 0L || nowMs < lastPersistedMs) return true
        return (nowMs - lastPersistedMs) >= autoCheckCooldownMs(isBeta, isColdStart)
    }

    /** Matches `vera/proofs/UpdateSheetSpec.lean` (`effectiveLastCheck`). */
    internal fun effectiveLastCheckMs(nowMs: Long, lastPersistedMs: Long, ran: Boolean): Long =
        if (ran) nowMs else lastPersistedMs

    /** Matches `vera/proofs/UpdateSheetSpec.lean` (`showUpdateBadge`). */
    internal fun showUpdateBadge(availableNewer: Boolean, skipped: Boolean): Boolean =
        availableNewer && !skipped

    internal data class PersistedUpdate(
        val pendingSessionId: Int? = null,
        val targetVersion: String? = null,
        val relaunchDone: Boolean = false,
    ) {
        val hasPendingTarget: Boolean get() = !targetVersion.isNullOrBlank()
    }

    internal sealed class PostUpdateEvent {
        data class Commit(val sessionId: Int?, val targetVersion: String) : PostUpdateEvent()
        data class ReceiveSuccess(val sessionId: Int) : PostUpdateEvent()
        data class ReceiveFailureOrAbort(val sessionId: Int) : PostUpdateEvent()
        data object ReceivePackageReplaced : PostUpdateEvent()
        data class AppLaunched(val versionMatches: Boolean, val sessionStillAlive: Boolean) : PostUpdateEvent()
    }

    internal data class PostUpdateResult(
        val state: PersistedUpdate,
        val triggerRelaunchAndNotify: Boolean = false,
        val cancelNotifyAndShowUpdated: Boolean = false,
    )

    /** Pure post-update handoff across process death; matches `vera/proofs/UpdateInstallSpec.lean` (`postUpdateStep`). */
    internal fun postUpdateStep(p: PersistedUpdate, e: PostUpdateEvent): PostUpdateResult = when (e) {
        is PostUpdateEvent.Commit ->
            PostUpdateResult(PersistedUpdate(e.sessionId, e.targetVersion, relaunchDone = false))
        is PostUpdateEvent.ReceiveSuccess ->
            if (p.pendingSessionId != null && p.pendingSessionId == e.sessionId && !p.relaunchDone) {
                PostUpdateResult(
                    state = p.copy(pendingSessionId = null, relaunchDone = true),
                    triggerRelaunchAndNotify = true,
                )
            } else {
                PostUpdateResult(p)
            }
        is PostUpdateEvent.ReceiveFailureOrAbort ->
            if (p.pendingSessionId != null && p.pendingSessionId == e.sessionId) {
                PostUpdateResult(PersistedUpdate())
            } else {
                PostUpdateResult(p)
            }
        PostUpdateEvent.ReceivePackageReplaced ->
            if (p.hasPendingTarget && !p.relaunchDone) {
                PostUpdateResult(
                    state = p.copy(pendingSessionId = null, relaunchDone = true),
                    triggerRelaunchAndNotify = true,
                )
            } else {
                PostUpdateResult(p)
            }
        is PostUpdateEvent.AppLaunched ->
            if (p.hasPendingTarget && e.versionMatches) {
                PostUpdateResult(
                    state = PersistedUpdate(),
                    cancelNotifyAndShowUpdated = true,
                )
            } else if (p.hasPendingTarget && !e.sessionStillAlive) {
                PostUpdateResult(PersistedUpdate())
            } else {
                PostUpdateResult(p)
            }
    }

    private val postUpdateLock = Any()

    private fun readPersistedUpdate(context: Context): PersistedUpdate {
        val prefs = context.getSharedPreferences("updates", Context.MODE_PRIVATE)
        val rawSid = prefs.getInt(PREF_PENDING_SESSION_ID, -1)
        val target = prefs.getString(PREF_PENDING_TARGET_VERSION, null)?.takeIf { it.isNotBlank() }
        val relaunchDone = prefs.getBoolean(PREF_PENDING_RELAUNCH_DONE, false)
        return PersistedUpdate(
            pendingSessionId = rawSid.takeIf { it >= 0 },
            targetVersion = target,
            relaunchDone = relaunchDone,
        )
    }

    private fun writePersistedUpdate(context: Context, state: PersistedUpdate, synchronous: Boolean) {
        val editor = context.getSharedPreferences("updates", Context.MODE_PRIVATE).edit()
        if (state.pendingSessionId != null) editor.putInt(PREF_PENDING_SESSION_ID, state.pendingSessionId)
        else editor.remove(PREF_PENDING_SESSION_ID)
        if (!state.targetVersion.isNullOrBlank()) editor.putString(PREF_PENDING_TARGET_VERSION, state.targetVersion)
        else editor.remove(PREF_PENDING_TARGET_VERSION)
        if (state.relaunchDone) editor.putBoolean(PREF_PENDING_RELAUNCH_DONE, true)
        else editor.remove(PREF_PENDING_RELAUNCH_DONE)
        if (synchronous) editor.commit() else editor.apply()
    }

    internal fun recordPendingUpdate(context: Context, sessionId: Int?, targetVersion: String) {
        synchronized(postUpdateLock) {
            val res = postUpdateStep(readPersistedUpdate(context), PostUpdateEvent.Commit(sessionId, targetVersion))
            // Synchronous commit: Android may kill this process immediately after session.commit().
            writePersistedUpdate(context, res.state, synchronous = true)
        }
    }

    internal fun clearPendingUpdate(context: Context) {
        synchronized(postUpdateLock) {
            writePersistedUpdate(context, PersistedUpdate(), synchronous = false)
        }
    }

    private fun handlePostUpdateBroadcast(context: Context, event: PostUpdateEvent) {
        val targetToNotify: String? = synchronized(postUpdateLock) {
            val cur = readPersistedUpdate(context)
            val res = postUpdateStep(cur, event)
            if (res.state != cur) {
                writePersistedUpdate(context, res.state, synchronous = res.triggerRelaunchAndNotify)
            }
            if (res.triggerRelaunchAndNotify) cur.targetVersion ?: BuildConfigVersion.name(context) else null
        }
        if (targetToNotify != null) {
            Phone.onUpdateInstalledRelaunch(context, targetToNotify)
        }
    }

    internal fun onInstallSuccessBroadcast(context: Context, sessionId: Int) =
        handlePostUpdateBroadcast(context, PostUpdateEvent.ReceiveSuccess(sessionId))

    internal fun onInstallFailureOrAbortBroadcast(context: Context, sessionId: Int) =
        handlePostUpdateBroadcast(context, PostUpdateEvent.ReceiveFailureOrAbort(sessionId))

    internal fun onPackageReplaced(context: Context) =
        handlePostUpdateBroadcast(context, PostUpdateEvent.ReceivePackageReplaced)

    /** Called once from MainActivity.onCreate before checkApp: confirms a completed update and hydrates the Profile badge. */
    fun onAppStarted(activity: MainActivity) {
        val current = BuildConfigVersion.name(activity)
        val whatsNew = offerWhatsNew(activity, current)
        val completed = synchronized(postUpdateLock) {
            val cur = readPersistedUpdate(activity)
            val target = cur.targetVersion
            val matches = target != null && !isNewer(target, current)
            val sessionStillAlive = cur.pendingSessionId != null && Phone.isInstallSessionAlive(activity, cur.pendingSessionId)
            val res = postUpdateStep(cur, PostUpdateEvent.AppLaunched(versionMatches = matches, sessionStillAlive = sessionStillAlive))
            if (res.state != cur) {
                writePersistedUpdate(activity, res.state, synchronous = false)
            }
            res.cancelNotifyAndShowUpdated
        }
        if (completed) {
            Phone.cancelUpdatedNotification(activity)
            activity.getSharedPreferences("updates", Context.MODE_PRIVATE)
                .edit()
                .remove(PREF_AVAILABLE_VERSION)
                .apply()
            Phone.setAvailableUpdate(null)
            thread(name = "vera-update-cleanup") {
                if (canWipeUpdateCache() && !downloading.get()) {
                    runCatching { File(activity.cacheDir, "updates").deleteRecursively() }
                }
            }
            // the What's new sheet says the version itself
            if (!whatsNew) Phone.showJustUpdated(activity, current)
        } else {
            Phone.cancelUpdatedNotification(activity)
            refreshAvailableBadge(activity)
        }
    }

    /** What an open does about What's new: whether the sheet is due, and the version to save once it's settled */
    internal data class WhatsNewStep(val shows: Boolean, val newest: Long)

    /**
     * The first open after an update shows this version's notes, once. [seen] is the newest version whose notes this
     * device is done with, [wasHere] whether Vera was on it before this version (all there is to go by the first
     * time). When it [WhatsNewStep.shows], [WhatsNewStep.newest] is saved only as the sheet comes on screen, so a
     * video or Who's watching in the way doesn't lose it. Proved in vera/proofs/WhatsNewSpec.lean.
     */
    internal fun whatsNewStep(seen: Long?, current: Long, wasHere: Boolean, hasNotes: Boolean): WhatsNewStep {
        val updated = if (seen != null) seen < current else wasHere
        return WhatsNewStep(shows = hasNotes && updated, newest = maxOf(seen ?: current, current))
    }

    /**
     * Ordering number for What's new: X.Y.Z on release builds (so a release shows its notes once),
     * or the monotonically increasing 4th-segment beta build number on Vera Beta (so each beta build
     * with generated notes shows once). Returns null when [version] has no parseable version.
     */
    internal fun whatsNewOrder(version: String?, includeBetaBuild: Boolean = false): Long? {
        if (includeBetaBuild) {
            val beta = WHATS_NEW_BETA_RE.find(version ?: return null)
            if (beta != null) return beta.groupValues[4].toLongOrNull()
        }
        val (major, minor, patch) = WHATS_NEW_VERSION_RE.find(version ?: return null)?.destructured ?: return null
        return (major.toLong() * 1_000_000L + minor.toLong()) * 1_000_000L + patch.toLong()
    }

    private val WHATS_NEW_VERSION_RE = Regex("""^(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?!\d)""")
    private val WHATS_NEW_BETA_RE = Regex("""^(\d{1,6})\.(\d{1,6})\.(\d{1,6})\.(\d{1,9})(?!\d)""")

    /** The notes this build carries (vera/build-bundles.mjs writes them); "" for a build without them, which still starts */
    internal fun whatsNewNotes(open: () -> InputStream): String = try {
        open().use { it.readBytes().toString(Charsets.UTF_8) }
    } catch (e: IOException) {
        logWarn("What's new: this build has no readable whats-new.md, so no notes show: $e")
        ""
    }

    /** Hands this version's notes to the What's new sheet if they're due; true when it will show */
    private fun offerWhatsNew(activity: MainActivity, current: String): Boolean {
        val order = whatsNewOrder(current, includeBetaBuild = BuildConfig.IS_BETA) ?: return false
        val seenKey = if (BuildConfig.IS_BETA) PREF_WHATS_NEW_SEEN_BETA else PREF_WHATS_NEW_SEEN
        val prefs = activity.getSharedPreferences("updates", Context.MODE_PRIVATE)
        val seen = if (prefs.contains(seenKey)) prefs.getLong(seenKey, 0L) else null
        if (seen != null && seen >= order) return false
        val app = activity.packageManager.getPackageInfo(activity.packageName, 0)
        val notes = releaseNotesFor(whatsNewNotes { activity.assets.open("whats-new.md") }, notesDevice())
        val step = whatsNewStep(seen, order, wasHere = app.firstInstallTime < app.lastUpdateTime, hasNotes = notes != null)
        fun settle() = prefs.edit().putLong(seenKey, step.newest).apply()
        if (step.shows && notes != null) return Phone.showWhatsNew(activity, current, notes, onScreen = ::settle)
        settle()
        return false
    }

    internal fun refreshAvailableBadge(context: Context) {
        val prefs = context.getSharedPreferences("updates", Context.MODE_PRIVATE)
        val saved = prefs.getString(PREF_AVAILABLE_VERSION, null)?.takeIf { it.isNotBlank() }
        val current = BuildConfigVersion.name(context)
        val newer = saved != null && isNewer(saved, current)
        val skipped = saved != null && prefs.getString("skipped", null) == saved
        if (showUpdateBadge(newer, skipped)) {
            Phone.setAvailableUpdate(saved)
        } else {
            if (!newer && saved != null) {
                prefs.edit().remove(PREF_AVAILABLE_VERSION).apply()
            }
            Phone.setAvailableUpdate(null)
        }
    }

    /** A TV app is rarely closed: it comes back from Home for days, so look again when it does */
    fun onResume(activity: MainActivity) {
        reconcileInstallOnResume(activity)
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
    private var pendingInstall: ((MainActivity) -> Unit)? = null
    internal val installTracker = UpdateInstallMachine()

    internal enum class InstallFailReason { CONFIRM_LAUNCH_FAILED, INSTALLER_FAILED }

    internal sealed class InstallPhaseEffect {
        data object None : InstallPhaseEffect()
        data object ToAvailable : InstallPhaseEffect()
        data class ToFailed(val reason: InstallFailReason) : InstallPhaseEffect()
    }

    internal sealed class InstallState {
        data object Idle : InstallState()
        data object ExternalView : InstallState()
        data class SessionActive(
            val sessionId: Int,
            val pendingConfirm: Boolean = false,
            val resumedWhileAlive: Boolean = false,
        ) : InstallState()
    }

    internal sealed class InstallEvent {
        data object BeginExternal : InstallEvent()
        data class BeginSession(val sessionId: Int) : InstallEvent()
        data class BroadcastPendingUserAction(
            val sessionId: Int,
            val inForeground: Boolean,
            val launchSucceeded: Boolean,
        ) : InstallEvent()
        data class BroadcastSuccess(val sessionId: Int) : InstallEvent()
        data class BroadcastAborted(val sessionId: Int) : InstallEvent()
        data class BroadcastFailed(val sessionId: Int) : InstallEvent()
        data class CallbackFinished(val sessionId: Int, val success: Boolean) : InstallEvent()
        data class OnResume(val sessionExists: Boolean, val deferredLaunchSucceeded: Boolean) : InstallEvent()
        data object UserCancel : InstallEvent()
    }

    internal data class InstallStepResult(
        val state: InstallState,
        val phase: InstallPhaseEffect = InstallPhaseEffect.None,
        val abandonSession: Int? = null,
        val launchDeferredConfirm: Boolean = false,
    )

    /**
     * Pure state machine matching `vera/proofs/UpdateInstallSpec.lean`.
     * Tracks Android 12+ PackageInstaller sessions and legacy ACTION_VIEW installs so `onResume`,
     * `UpdateReceiver`, `SessionCallback`, and user cancellation never reset a live install or
     * react to stale broadcasts from an old session.
     */
    internal class UpdateInstallMachine(initial: InstallState = InstallState.Idle) {
        private val lock = Any()
        @Volatile
        private var current: InstallState = initial

        val state: InstallState
            get() = current

        fun reset() = synchronized(lock) {
            current = InstallState.Idle
        }

        fun canStartNewDownload(sessionExists: Boolean): Boolean = synchronized(lock) {
            when (current) {
                is InstallState.SessionActive -> !sessionExists
                else -> true
            }
        }

        fun step(event: InstallEvent): InstallStepResult = synchronized(lock) {
            val res = reduce(current, event)
            current = res.state
            res
        }

        companion object {
            fun reduce(s: InstallState, e: InstallEvent): InstallStepResult = when (e) {
                InstallEvent.BeginExternal ->
                    InstallStepResult(InstallState.ExternalView)
                is InstallEvent.BeginSession ->
                    InstallStepResult(InstallState.SessionActive(e.sessionId, pendingConfirm = false, resumedWhileAlive = false))
                is InstallEvent.BroadcastPendingUserAction -> when (s) {
                    is InstallState.SessionActive -> when {
                        e.sessionId != s.sessionId -> InstallStepResult(s)
                        e.inForeground -> if (e.launchSucceeded) {
                            InstallStepResult(s.copy(pendingConfirm = false))
                        } else {
                            InstallStepResult(
                                state = InstallState.Idle,
                                phase = InstallPhaseEffect.ToFailed(InstallFailReason.CONFIRM_LAUNCH_FAILED),
                                abandonSession = s.sessionId,
                            )
                        }
                        else -> InstallStepResult(s.copy(pendingConfirm = true))
                    }
                    else -> InstallStepResult(s)
                }
                is InstallEvent.BroadcastSuccess -> when (s) {
                    is InstallState.SessionActive ->
                        if (e.sessionId != s.sessionId) InstallStepResult(s)
                        else InstallStepResult(InstallState.Idle)
                    else -> InstallStepResult(s)
                }
                is InstallEvent.BroadcastAborted -> when (s) {
                    is InstallState.SessionActive ->
                        if (e.sessionId != s.sessionId) InstallStepResult(s)
                        else InstallStepResult(InstallState.Idle, InstallPhaseEffect.ToAvailable)
                    else -> InstallStepResult(s)
                }
                is InstallEvent.BroadcastFailed -> when (s) {
                    is InstallState.SessionActive ->
                        if (e.sessionId != s.sessionId) InstallStepResult(s)
                        else InstallStepResult(
                            InstallState.Idle,
                            InstallPhaseEffect.ToFailed(InstallFailReason.INSTALLER_FAILED),
                        )
                    else -> InstallStepResult(s)
                }
                is InstallEvent.CallbackFinished -> when (s) {
                    is InstallState.SessionActive -> when {
                        e.sessionId != s.sessionId -> InstallStepResult(s)
                        e.success -> InstallStepResult(InstallState.Idle)
                        else -> InstallStepResult(InstallState.Idle, InstallPhaseEffect.ToAvailable)
                    }
                    else -> InstallStepResult(s)
                }
                is InstallEvent.OnResume -> when (s) {
                    InstallState.Idle -> InstallStepResult(s)
                    InstallState.ExternalView ->
                        InstallStepResult(InstallState.Idle, InstallPhaseEffect.ToAvailable)
                    is InstallState.SessionActive -> when {
                        !e.sessionExists ->
                            InstallStepResult(InstallState.Idle, InstallPhaseEffect.ToAvailable)
                        s.pendingConfirm -> if (e.deferredLaunchSucceeded) {
                            InstallStepResult(
                                state = s.copy(pendingConfirm = false, resumedWhileAlive = true),
                                launchDeferredConfirm = true,
                            )
                        } else {
                            InstallStepResult(
                                state = InstallState.Idle,
                                phase = InstallPhaseEffect.ToFailed(InstallFailReason.CONFIRM_LAUNCH_FAILED),
                                abandonSession = s.sessionId,
                                launchDeferredConfirm = true,
                            )
                        }
                        else -> InstallStepResult(s.copy(pendingConfirm = false, resumedWhileAlive = true))
                    }
                }
                InstallEvent.UserCancel -> when (s) {
                    InstallState.Idle -> InstallStepResult(s)
                    InstallState.ExternalView ->
                        InstallStepResult(InstallState.Idle, InstallPhaseEffect.ToAvailable)
                    is InstallState.SessionActive ->
                        InstallStepResult(
                            state = InstallState.Idle,
                            phase = InstallPhaseEffect.ToAvailable,
                            abandonSession = s.sessionId,
                        )
                }
            }
        }
    }

    internal fun isActiveInstallSession(sessionId: Int): Boolean {
        val cur = installTracker.state
        return cur is InstallState.SessionActive && cur.sessionId == sessionId
    }

    internal fun onInstallSessionCommitted(sessionId: Int) {
        installTracker.step(InstallEvent.BeginSession(sessionId))
    }

    internal fun onInstallSessionCommitFailed(context: Context, sessionId: Int) {
        val cur = installTracker.state
        if (cur is InstallState.SessionActive && cur.sessionId == sessionId) {
            installTracker.reset()
        }
        clearPendingUpdate(context)
        Phone.abandonInstallSession(context, sessionId)
    }

    internal fun onInstallPendingUserAction(
        context: Context,
        sessionId: Int,
        inForeground: Boolean,
        launchSucceeded: Boolean,
    ): Boolean {
        val before = installTracker.state
        if (before !is InstallState.SessionActive || before.sessionId != sessionId) return false
        val res = installTracker.step(
            InstallEvent.BroadcastPendingUserAction(sessionId, inForeground, launchSucceeded),
        )
        applyInstallStep(context, res)
        return true
    }

    internal fun onInstallStatus(
        context: Context,
        sessionId: Int,
        status: Int,
        statusMessage: String?,
    ): Boolean {
        if (status == android.content.pm.PackageInstaller.STATUS_SUCCESS) {
            val cur = installTracker.state
            if (cur is InstallState.SessionActive && cur.sessionId == sessionId) {
                installTracker.step(InstallEvent.BroadcastSuccess(sessionId))
            }
            onInstallSuccessBroadcast(context, sessionId)
            return true
        }
        val before = installTracker.state
        if (before !is InstallState.SessionActive || before.sessionId != sessionId) {
            // Process may have died while the installer prompt was up; clear any matching persisted pending update.
            onInstallFailureOrAbortBroadcast(context, sessionId)
            return false
        }
        val event = when (status) {
            android.content.pm.PackageInstaller.STATUS_FAILURE_ABORTED -> InstallEvent.BroadcastAborted(sessionId)
            else -> InstallEvent.BroadcastFailed(sessionId)
        }
        val res = installTracker.step(event)
        if (status != android.content.pm.PackageInstaller.STATUS_FAILURE_ABORTED) {
            logWarn("PackageInstaller status=$status msg=${statusMessage ?: "(none)"}")
            VeraCrashLog.record(context, "update", "install", installStatusTag(status), status)
        }
        applyInstallStep(context, res, status = status, statusMessage = statusMessage)
        return true
    }

    internal fun onInstallCallbackFinished(sessionId: Int, success: Boolean) {
        val res = installTracker.step(InstallEvent.CallbackFinished(sessionId, success))
        applyInstallPhaseEffect(res.phase)
    }

    private fun reconcileInstallOnResume(activity: MainActivity) {
        when (val cur = installTracker.state) {
            InstallState.Idle -> return
            InstallState.ExternalView -> {
                val res = installTracker.step(InstallEvent.OnResume(sessionExists = false, deferredLaunchSucceeded = true))
                applyInstallStep(activity, res)
            }
            is InstallState.SessionActive -> {
                val alive = Phone.isInstallSessionAlive(activity, cur.sessionId)
                val deferredOk = if (alive && cur.pendingConfirm) {
                    Phone.launchDeferredInstallConfirm(activity, cur.sessionId)
                } else {
                    true
                }
                val res = installTracker.step(InstallEvent.OnResume(sessionExists = alive, deferredLaunchSucceeded = deferredOk))
                if (res.state is InstallState.SessionActive && res.state.resumedWhileAlive) {
                    Phone.setInstallResumed(true)
                }
                applyInstallStep(activity, res)
            }
        }
    }

    private fun reconcileDeadInstallSession(context: Context) {
        val cur = installTracker.state as? InstallState.SessionActive ?: return
        if (!Phone.isInstallSessionAlive(context, cur.sessionId)) {
            val res = installTracker.step(InstallEvent.OnResume(sessionExists = false, deferredLaunchSucceeded = true))
            applyInstallStep(context, res)
        }
    }

    internal fun cancelInstall(activity: MainActivity) {
        val res = installTracker.step(InstallEvent.UserCancel)
        applyInstallStep(activity, res)
    }

    /** Shared exit point for non-success [UpdateInstallMachine] steps: abandons sessions, clears persisted pending state on Idle, and updates UI phase. (STATUS_SUCCESS intentionally skips clearing persisted state so the post-update receiver and next launch can notify and confirm.) */
    private fun applyInstallStep(
        context: Context,
        res: InstallStepResult,
        status: Int? = null,
        statusMessage: String? = null,
    ) {
        if (res.state == InstallState.Idle) clearPendingUpdate(context)
        res.abandonSession?.let { Phone.abandonInstallSession(context, it) }
        applyInstallPhaseEffect(res.phase, status = status, statusMessage = statusMessage)
    }

    private fun applyInstallPhaseEffect(
        effect: InstallPhaseEffect,
        status: Int? = null,
        statusMessage: String? = null,
    ) {
        when (effect) {
            InstallPhaseEffect.None -> Unit
            InstallPhaseEffect.ToAvailable -> Phone.updatePhase(Phase.Available)
            is InstallPhaseEffect.ToFailed -> {
                val msg = when (effect.reason) {
                    InstallFailReason.CONFIRM_LAUNCH_FAILED ->
                        "Android's install prompt didn't open. Try again."
                    InstallFailReason.INSTALLER_FAILED ->
                        userFacingInstallError(status ?: android.content.pm.PackageInstaller.STATUS_FAILURE, statusMessage)
                }
                Phone.updatePhase(Phase.Failed(msg))
            }
        }
    }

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

    internal fun notesDevice(phoneUi: Boolean = BuildConfig.PHONE_UI): NotesDevice =
        if (phoneUi) NotesDevice.PHONE else NotesDevice.TV

    internal fun fromApi(
        client: OkHttpClient = http,
        device: NotesDevice = notesDevice(),
    ): Latest? {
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
            return fromBetaApi(client, device)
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
            notes = releaseNotesFor(release.optString("body"), device),
            releasePageUrl = release.optString("html_url").takeIf { isAllowedUpdateUrl(it) },
        )
    }

    /**
     * Scans GitHub's releases pages (up to [MAX_BETA_RELEASE_PAGES] pages of 100) because GitHub
     * orders non-prereleases ahead of prereleases; highest beta build with an uploaded APK wins.
     */
    internal fun fromBetaApi(
        client: OkHttpClient = http,
        device: NotesDevice = notesDevice(),
        baseName: String = APK_ASSET,
        supportedAbis: Array<String>? = Build.SUPPORTED_ABIS,
    ): Latest? {
        var best: Pair<Int, Latest>? = null
        for (page in 1..MAX_BETA_RELEASE_PAGES) {
            val url = if (page == 1) BETA_RELEASES_URL else "$BETA_RELEASES_URL&page=$page"
            val body = get(url, client) ?: return best?.second
            val list = org.json.JSONArray(body)
            for (i in 0 until list.length()) {
                val r = list.optJSONObject(i) ?: continue
                val build = BETA_TAG.matchEntire(r.optString("tag_name"))?.groupValues?.get(1)?.toIntOrNull()
                if (build == null || !r.optBoolean("prerelease") || r.optBoolean("draft")) continue
                val version = sanitizeVersion(r.optString("tag_name").removePrefix("beta-")) ?: continue
                val assets = r.optJSONArray("assets") ?: continue
                val asset = pickAsset(assets, baseName, supportedAbis) ?: continue
                val assetUrl = asset.optString("url").takeIf { isAllowedUpdateUrl(it) } ?: continue
                val candidate = Latest(
                    version = version,
                    url = assetUrl,
                    size = asset.optLong("size", -1),
                    assetName = asset.optString("name").ifEmpty { null },
                    sha256SumsUrl = findSha256SumsUrl(assets),
                    notes = releaseNotesFor(r.optString("body"), device),
                    releasePageUrl = r.optString("html_url").takeIf { isAllowedUpdateUrl(it) },
                )
                if (best == null || build > best.first) best = build to candidate
            }
            val lastIsPrerelease = list.length() == 100 && list.optJSONObject(99)?.optBoolean("prerelease") == true
            if ((best != null && !lastIsPrerelease) || list.length() < 100) break
        }
        return best?.second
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
    private const val LOOKING = "Looking for an update…"
    private var veraRunning = false
    @Volatile private var veraOffered: String? = null
    @Volatile private var lastApiCode: Int? = null
    @Volatile private var lastApiError: String? = null

    /** [inRow]: asked from Profile on the phone, whose row says how it goes ([VeraUpdatePrompt.check]) instead of a notice */
    fun checkApp(activity: MainActivity, veraAsked: Boolean = false, inRow: Boolean = false) {
        if (inRow) VeraUpdatePrompt.checked(VeraUpdatePrompt.CheckState.Looking, LOOKING)
        thread(name = "dxbi-app-update") { veraCheckInTurn(activity, veraAsked, inRow) }
    }

    private fun veraCheckInTurn(activity: MainActivity, veraAsked: Boolean, inRow: Boolean) {
        synchronized(veraLock) {
            if (veraRunning && !veraAsked) return
            while (veraRunning) veraLock.wait()
            veraRunning = true
        }
        try {
            veraCheckApp(activity, inRow) { veraAsked }
        } finally {
            if (inRow) VeraUpdatePrompt.checkOver()
            synchronized(veraLock) {
                veraRunning = false
                veraLock.notifyAll()
            }
        }
    }

    private fun veraCheckApp(activity: MainActivity, inRow: Boolean, asked: () -> Boolean) {
        fun veraSay(state: VeraUpdatePrompt.CheckState, text: String, row: String = text) {
            if (inRow) VeraUpdatePrompt.checked(state, row)
            else if (asked()) activity.runOnUiThread { Phone.updateNotice(activity, text) }
        }
        fun veraFailed() = veraSay(
            VeraUpdatePrompt.CheckState.Failed, "Couldn't check for updates right now. Try again in a moment.",
            row = "Couldn't check right now. Tap to try again.",
        )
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
                reconcileDeadInstallSession(activity)
                if (Phone.reopenUpdate()) return
                offering = false
            } else {
                return
            }
        }
        if (!ENABLED) { veraSay(VeraUpdatePrompt.CheckState.Failed, "This build doesn't update itself."); return }
        val prefs = activity.getSharedPreferences("updates", Context.MODE_PRIVATE)
        val now = System.currentTimeMillis()
        val isColdStart = lastCheck == 0L
        val lastPersisted = prefs.getLong("veraLastCheck", 0L)
        // Vera: looks for a new release at most once a day (2 min on beta cold start, 5 min on beta resume); a failed look tries next start
        if (!asked() && !shouldRunAutoCheck(now, lastPersisted, BuildConfig.IS_BETA, isColdStart)) {
            lastCheck = effectiveLastCheckMs(now, lastPersisted, ran = false)
            refreshAvailableBadge(activity)
            return
        }
        lastCheck = effectiveLastCheckMs(now, lastPersisted, ran = true)
        veraSay(VeraUpdatePrompt.CheckState.Looking, LOOKING)
        if (veraToken == null) veraToken = readToken(activity)
        try {
            val current = BuildConfigVersion.name(activity)
            val cachedOffer = offeredRelease?.takeIf { isNewer(it.version, current) }
            val live = try { fromApi() } catch (e: Exception) { synchronized(veraLock) { lastApiError = e.javaClass.simpleName }; null } ?: fromPage()
            if (live != null) prefs.edit().putLong("veraLastCheck", System.currentTimeMillis()).apply()
            val found = live ?: (if (asked()) cachedOffer else null)
                ?: run { VeraCrashLog.record(activity, "update", "noRelease", lastApiError, lastApiCode); veraFailed(); return }
            val latest = found.version
            if (!isNewer(latest, current)) {
                prefs.edit().remove(PREF_AVAILABLE_VERSION).apply()
                Phone.setAvailableUpdate(null)
                veraSay(VeraUpdatePrompt.CheckState.Latest, "You have the latest: Vera $current")
                return
            }
            prefs.edit().putString(PREF_AVAILABLE_VERSION, latest).apply()
            val isSkipped = prefs.getString("skipped", null) == latest
            Phone.setAvailableUpdate(if (showUpdateBadge(availableNewer = true, skipped = isSkipped)) latest else null)
            if (!asked() && isSkipped) return
            if (!asked() && veraOffered == latest) return
            activity.runOnUiThread {
                if (activity.isFinishing || offering || (!asked() && veraOffered == latest)) return@runOnUiThread
                offering = true
                veraOffered = latest
                offeredRelease = found
                if (Phone.offerUpdate(activity, current, found)) return@runOnUiThread
                val dialog = AlertDialog.Builder(activity)
                    .setTitle("Update available")
                    .setMessage(formatTvDialogMessage(current, latest, found.notes))
                    .setPositiveButton("Update now") { _, _ -> download(activity, found.url, found.size, latest) }
                    .setNegativeButton("Not now", null)
                    .setOnDismissListener { offering = false }
                    .show()
                // Android selects the first button on a remote: OK must never mean Skip
                dialog.getButton(AlertDialog.BUTTON_POSITIVE)?.requestFocus()
            }
        } catch (e: Exception) {
            VeraCrashLog.record(activity, "update", "check", e.javaClass.simpleName)
            veraFailed()
        }
    }

    internal fun startDownload(activity: MainActivity) {
        val release = offeredRelease ?: return
        download(activity, release.url, release.size, release.version, fromPhoneSheet = true)
    }

    internal fun openInstallPermissionSettings(activity: MainActivity) {
        // (Android 7 has one switch for every app, and the installer asks for it itself)
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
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
        if (installTracker.state is InstallState.ExternalView) {
            installTracker.reset()
        }
        if (!downloading.get()) offering = false
    }

    internal fun skipOfferedVersion(activity: MainActivity) {
        val version = offeredRelease?.version ?: return
        pendingInstall = null
        if (installTracker.state is InstallState.ExternalView) {
            installTracker.reset()
        }
        activity.getSharedPreferences("updates", Context.MODE_PRIVATE)
            .edit()
            .putString("skipped", version)
            .apply()
        Phone.setAvailableUpdate(null)
        if (!downloading.get()) offering = false
        Phone.updateNotice(activity, "Skipped Vera $version")
    }

    internal fun canWipeUpdateCache(state: InstallState = installTracker.state): Boolean =
        state !is InstallState.SessionActive && state !is InstallState.ExternalView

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
        // Never start a second download/install while a live PackageInstaller session is still running.
        val activeSession = installTracker.state as? InstallState.SessionActive
        if (activeSession != null) {
            val alive = Phone.isInstallSessionAlive(activity, activeSession.sessionId)
            if (!installTracker.canStartNewDownload(alive)) {
                if (fromPhoneSheet) {
                    Phone.updatePhase(Phase.Installing)
                    Phone.reopenUpdate()
                }
                return
            }
            installTracker.step(InstallEvent.OnResume(sessionExists = false, deferredLaunchSucceeded = true))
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
            try {
                val updatesRoot = File(activity.cacheDir, "updates").apply { mkdirs() }
                if (canWipeUpdateCache()) {
                    updatesRoot.listFiles()?.forEach { runCatching { it.deleteRecursively() } }
                }
                val dir = File(updatesRoot, "dl-${java.util.UUID.randomUUID()}").apply { mkdirs() }
                val apk = File(dir, "dxbi-tv-$safeVersion.apk")
                if (apk.canonicalFile.parentFile != dir.canonicalFile) {
                    throw IllegalStateException("the update path is invalid")
                }
                val requireSha256 = !BuildConfig.IS_BETA && REPO.equals("Oldales/vera", ignoreCase = true)
                val expectedSha256 = resolveExpectedSha256(releaseMeta, requireSha256)
                // A download cut short (slow Wi-Fi, the TV sleeping) is tried again before giving up; one that
                // would fail the same way every time (damaged, untrusted, not Vera) isn't
                var problem: String? = null
                for (attempt in 1..MAX_DOWNLOAD_ATTEMPTS) {
                    problem = fetchApk(
                        url, apk, size, safeVersion, expectedSha256, activity,
                        onProgress = if (fromPhoneSheet) ({ got, total -> Phone.updatePhase(Phase.Downloading(got, total)) }) else null,
                        onVerifying = if (fromPhoneSheet) ({ Phone.updatePhase(Phase.Verifying) }) else null,
                    )
                    if (problem == null || !retryAgain(problem, attempt)) break
                }
                if (problem != null) throw IllegalStateException(problem)
                if (fromPhoneSheet) Phone.updatePhase(Phase.Verifying)
                if (!verifyApkPackage(activity, apk.path, safeVersion)) {
                    apk.delete()
                    throw IllegalStateException("the downloaded update failed signature verification")
                }
                if (fromPhoneSheet) Phone.updatePhase(Phase.Installing)
                // Hold the download guard until install() has finished streaming the verified APK into PackageInstaller.
                install(activity, apk, safeVersion, fromPhoneSheet)
            } catch (e: Exception) {
                logWarn("Update download failed: ${e.message ?: e.javaClass.simpleName}")
                VeraCrashLog.record(activity, "update", "download", e.javaClass.simpleName, extractHttpCode(e.message))
                if (fromPhoneSheet) {
                    Phone.updatePhase(Phase.Failed(userFacingError(e.message, safeVersion)))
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
                downloading.set(false)
            }
        }
    }

    internal const val MAX_DOWNLOAD_ATTEMPTS = 3

    /**
     * Whether the download loop tries again after [fetchApkWith] returned [problem] (attempt counts from 1).
     * Proved in vera/proofs/UpdateSheetSpec.lean (`retryAgain`).
     */
    internal fun retryAgain(problem: String, attempt: Int): Boolean {
        if (attempt >= MAX_DOWNLOAD_ATTEMPTS) return false
        val code = extractHttpCode(problem)
        if (code != null) return code == 408 || code == 429 || code in 500..599
        val text = problem.lowercase(Locale.US)
        return PERMANENT_DOWNLOAD_PROBLEMS.none { it in text }
    }

    private val PERMANENT_DOWNLOAD_PROBLEMS = listOf(
        "address isn't trusted", "untrusted update", "failed checksum verification", "isn't a vera ",
    )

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
    private fun install(activity: MainActivity, apk: File, targetVersion: String, fromPhoneSheet: Boolean = false) {
        if (Phone.install(activity, apk, targetVersion)) {
            // PackageInstaller now owns its staged copy; remove this download's temporary subdirectory.
            runCatching { apk.parentFile?.deleteRecursively() }
            return
        }
        recordPendingUpdate(activity, sessionId = null, targetVersion = targetVersion)
        if (fromPhoneSheet) installTracker.step(InstallEvent.BeginExternal)
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.updates", apk)
        activity.runOnUiThread {
            if (activity.isFinishing) {
                if (installTracker.state is InstallState.ExternalView) installTracker.reset()
                clearPendingUpdate(activity)
                return@runOnUiThread
            }
            try {
                activity.startActivity(Intent(Intent.ACTION_VIEW)
                    .setDataAndType(uri, "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK))
            } catch (e: Exception) {
                if (installTracker.state is InstallState.ExternalView) installTracker.reset()
                clearPendingUpdate(activity)
                logWarn("Failed to open Android app installer: ${e.javaClass.simpleName}")
                VeraCrashLog.record(activity, "update", "installOpen", e.javaClass.simpleName)
                if (fromPhoneSheet) {
                    Phone.updatePhase(Phase.Failed(userFacingError("Couldn't open Android's app installer.")))
                } else {
                    Toast.makeText(activity, "Couldn't open Android's app installer.", Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    private val HTTP_ERROR_RE = Regex("""^the server answered (\d+)""", RegexOption.IGNORE_CASE)
    private val TV_MD_LINK_RE = Regex("""\[([^\]]+)]\([^)]+\)""")
    private val TV_MD_CODE_RE = Regex("""`([^`]+)`""")
    private val TV_MD_BOLD_RE = Regex("""\*\*([^*]+)\*\*""")

    internal fun extractHttpCode(raw: String?): Int? =
        raw?.trim()?.let { HTTP_ERROR_RE.find(it)?.groupValues?.get(1)?.toIntOrNull() }

    /**
     * Turns raw lowercase internal download/verification errors into plain, properly written
     * sentences for the phone update sheet, explaining what happened and what the user can do.
     */
    internal fun userFacingError(raw: String?, version: String? = null): String {
        val text = raw?.trim().orEmpty()
        val lower = text.lowercase(Locale.US)
        val httpCode = extractHttpCode(text)
        return when {
            httpCode != null ->
                "Vera couldn't reach the update (error $httpCode). Try again in a moment."
            lower.contains("address isn't trusted") || lower.contains("untrusted update") ->
                "Vera couldn't confirm this download is safe, so it stopped. Try again later."
            lower.contains("update version couldn't be verified") || lower.contains("invalid update version") ->
                "Vera couldn't read this update. Try again later."
            lower.contains("path is invalid") || lower.contains("couldn't be saved") ->
                "Vera couldn't save the downloaded update. Free up some storage space and try again."
            lower.contains("missing sha256sums") || lower.contains("wasn't listed in sha256sums") ->
                "Vera couldn't confirm this update is safe, so it wasn't installed. Try again later."
            lower.contains("couldn't download sha256sums") ->
                "Vera couldn't finish checking the update. Check your connection and try again."
            lower.contains("empty update") ->
                "The download came back empty. Try again in a moment."
            lower.contains("was interrupted") ->
                "The download was interrupted. Check your connection and try again."
            lower.contains("was incomplete") ->
                "The download stopped before it finished. Check your connection and try again."
            lower.contains("failed checksum verification") ->
                "The download was damaged, so Vera didn't install it. Try again."
            lower.contains("isn't a vera ") ->
                "The download didn't pass Vera's safety check, so it wasn't installed. Try again later."
            lower.contains("failed signature verification") ->
                "The update didn't pass Vera's safety check, so it wasn't installed. Try again later."
            lower.contains("couldn't open android's app installer") ->
                "Android's installer didn't open. Try again."
            text.isNotEmpty() && text[0].isUpperCase() && (text.endsWith(".") || text.endsWith("!") || text.endsWith("?")) ->
                text
            else ->
                "Something went wrong with the update. Try again."
        }
    }

    internal fun installStatusTag(status: Int): String = when (status) {
        android.content.pm.PackageInstaller.STATUS_FAILURE_BLOCKED -> "blocked"
        android.content.pm.PackageInstaller.STATUS_FAILURE_CONFLICT -> "conflict"
        android.content.pm.PackageInstaller.STATUS_FAILURE_INCOMPATIBLE -> "incompatible"
        android.content.pm.PackageInstaller.STATUS_FAILURE_INVALID -> "invalid"
        android.content.pm.PackageInstaller.STATUS_FAILURE_STORAGE -> "storage"
        else -> "failed"
    }

    internal fun userFacingInstallError(status: Int, statusMessage: String? = null): String = when (status) {
        android.content.pm.PackageInstaller.STATUS_FAILURE_STORAGE ->
            "Not enough storage space to install the update. Free up some space and try again."
        android.content.pm.PackageInstaller.STATUS_FAILURE_CONFLICT,
        android.content.pm.PackageInstaller.STATUS_FAILURE_INCOMPATIBLE,
        -> "This update isn't compatible with the Vera you have installed."
        android.content.pm.PackageInstaller.STATUS_FAILURE_BLOCKED ->
            "Android blocked the installation. Check your device's install settings and try again."
        android.content.pm.PackageInstaller.STATUS_FAILURE_INVALID ->
            "Android couldn't read the download. Try again."
        else ->
            "Android couldn't finish installing the update. Try again."
    }

    /** Formats the TV AlertDialog message, keeping TV release notes compact so remote buttons stay reachable. */
    internal fun formatTvDialogMessage(
        current: String,
        latest: String,
        notes: String?,
        maxBullets: Int = 15,
        maxChars: Int = 1800,
    ): String {
        val header = "$current → $latest"
        val list = formatTvNotes(notes.orEmpty(), maxBullets, maxChars)
        return if (list.isEmpty()) header else "$header\n\nWhat's new:\n$list"
    }

    /** Release notes as plain category headings and "• …" lines for a TV dialog, cut after [maxBullets] or [maxChars]; "" when there are none */
    internal fun formatTvNotes(notes: String, maxBullets: Int, maxChars: Int): String {
        val headingRe = Regex("^#{1,6}\\s+(.+)$")
        val shown = mutableListOf<String>()
        var pendingHeading: String? = null
        var bulletCount = 0
        var chars = 0
        var truncated = false

        for (raw in notes.replace("\r\n", "\n").lineSequence()) {
            val trimmed = raw.trim()
            if (trimmed.isEmpty()) continue

            val headingMatch = headingRe.matchEntire(trimmed)
            if (headingMatch != null) {
                val title = headingMatch.groupValues[1]
                    .replace(TV_MD_LINK_RE, "$1")
                    .replace(TV_MD_CODE_RE, "$1")
                    .replace(TV_MD_BOLD_RE, "$1")
                    .trim()
                if (title.isNotEmpty()) pendingHeading = title
                continue
            }

            val plain = trimmed
                .removePrefix("- ")
                .removePrefix("* ")
                .replace(TV_MD_LINK_RE, "$1")
                .replace(TV_MD_CODE_RE, "$1")
                .replace(TV_MD_BOLD_RE, "$1")
                .trim()
            if (plain.isEmpty()) continue

            if (bulletCount >= maxBullets) {
                truncated = true
                break
            }

            val line = "• $plain"
            val headingExtra = pendingHeading?.let { h ->
                if (shown.isEmpty()) h.length else 2 + h.length
            } ?: 0
            val bulletSep = if (shown.isEmpty() && pendingHeading == null) 0 else 1
            val extraChars = headingExtra + bulletSep + line.length
            if (bulletCount > 0 && chars + extraChars > maxChars) {
                truncated = true
                break
            }

            if (pendingHeading != null) {
                if (shown.isNotEmpty()) shown.add("")
                shown.add(pendingHeading)
                chars += headingExtra
                pendingHeading = null
            }
            shown.add(line)
            bulletCount += 1
            chars += bulletSep + line.length
        }
        if (truncated) shown.add("• …")
        return shown.joinToString("\n")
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

