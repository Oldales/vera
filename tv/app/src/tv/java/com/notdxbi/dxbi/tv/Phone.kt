package com.notdxbi.dxbi.tv

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.widget.FrameLayout
import androidx.appcompat.app.AlertDialog
import androidx.lifecycle.Lifecycle
import androidx.media3.common.PlaybackException
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.MediaSession
import okhttp3.OkHttpClient
import org.json.JSONObject
import java.io.File
import com.notdxbi.dxbi.tv.playback.VeraNetSpeed
import com.notdxbi.dxbi.tv.playback.VeraPlayback

/** dx.bi TV has none of the phone app's UI parts (they're src/mobile's); TV playback hooks join through [TvPlayerHooks] */
object Phone {
    fun initApp(context: Context) {
        kotlin.concurrent.thread(name = "vera-codec-warm", isDaemon = true) {
            runCatching { android.media.MediaCodecList(android.media.MediaCodecList.REGULAR_CODECS).codecInfos }
        }
    }
    fun attach(activity: MainActivity, root: FrameLayout, js: (String) -> Unit) = Unit
    /** dx.bi TV has no native screens: the page is what shows */
    fun nativeScreens() = false
    fun pageScript(context: Context) = ""
    fun pageMessage(json: String) = Unit
    fun pageGone() = Unit
    /** dx.bi TV leaves every request of the page to the page */
    fun intercept(request: android.webkit.WebResourceRequest): android.webkit.WebResourceResponse? = null
    fun detach(activity: MainActivity) = Unit
    fun addonLink(link: android.net.Uri) = false
    fun netBudget(context: Context): String = VeraNetSpeed.budgetJson(context)
    fun play(activity: MainActivity, json: String) = false
    fun preparePlayback(json: String) = Unit
    fun reportSavedPlayback(activity: MainActivity, json: String) = false
    @UnstableApi
    fun player(host: PlayerHost, stream: JSONObject): PlayerHooks? = TvPlayerHooks(host, stream)
    /** No native phone player here, so no native skip lookup: dxbi-tv.js asks the plugin for skip times */
    fun nativeSkips(context: Context) = false
    fun install(activity: MainActivity, apk: File, targetVersion: String? = null) = false
    internal fun offerUpdate(activity: MainActivity, current: String, latest: Updates.Latest) = false
    internal fun updatePhase(phase: Updates.Phase) = Unit
    internal fun setInstallResumed(resumed: Boolean) = Unit
    internal fun reopenUpdate() = false
    internal fun setAvailableUpdate(version: String?) = Unit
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
        val main = Handler(Looper.getMainLooper())
        fun check(wasFree: Boolean) {
            if (activity.isFinishing || activity.isDestroyed) return
            activity.pageFree { free ->
                // without window focus another app, the player or a dialog is on top
                val nowFree = free && activity.hasWindowFocus()
                if (nowFree && wasFree) {
                    val dialog = AlertDialog.Builder(activity)
                        .setTitle("What's new in Vera $version")
                        .setMessage(Updates.formatTvNotes(notes, maxBullets = 8, maxChars = 700))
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
        android.widget.Toast.makeText(activity, text, android.widget.Toast.LENGTH_LONG).show()
    }
    fun offerOtherApp(activity: android.app.Activity, stream: JSONObject, reason: String, close: (openedElsewhere: Boolean) -> Unit) = false
}

@UnstableApi
private class TvPlayerHooks(private val host: PlayerHost, stream: JSONObject) : PlayerHooks {
    private val veraPlayback by lazy { VeraPlayback(host, stream, saved = false, tv = true) }
    private var session: MediaSession? = null

    override fun dataSource(online: DataSource.Factory): DataSource.Factory = veraPlayback.dataSource(online)
    override fun started(exo: ExoPlayer, controls: Controls) {
        veraPlayback.started(exo)
        if (host.activity.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) {
            ensureSession(exo)
        }
    }

    override fun onActivityStart(exo: ExoPlayer) {
        ensureSession(exo)
    }

    override fun onActivityStop() {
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
    override fun failed(error: PlaybackException, close: (PlaybackException) -> Unit): Boolean = veraPlayback.failed(error, close)
    override fun failureStats(): Map<String, Any>? = veraPlayback.withFailure()
    override fun bandwidthFailed(): Boolean = veraPlayback.gaveUpOnBandwidth()
    override fun closing(positionMs: Long, durationMs: Long) = veraPlayback.closing(positionMs, durationMs)
    override fun reloading() = veraPlayback.reloading()
    override val waiting: Boolean get() = veraPlayback.waiting
    override fun release() {
        veraPlayback.release()
        session?.release()
        session = null
    }
}
