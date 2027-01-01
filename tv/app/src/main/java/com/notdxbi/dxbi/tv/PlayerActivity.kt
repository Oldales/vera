package com.notdxbi.dxbi.tv

import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.widget.ImageView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.annotation.OptIn
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.res.ResourcesCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.core.view.doOnAttach
import androidx.lifecycle.Lifecycle
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.ResolvingDataSource
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.Renderer
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.exoplayer.text.TextOutput
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy
import androidx.media3.ui.CaptionStyleCompat
import androidx.media3.ui.PlayerView
import androidx.media3.ui.SubtitleView
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import org.json.JSONObject
import java.util.concurrent.TimeUnit
import com.notdxbi.dxbi.tv.diagnostics.VeraCrashLog
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.playback.BorrowRules
import com.notdxbi.dxbi.tv.playback.TransitionHost
import com.notdxbi.dxbi.tv.playback.PARTY_WAIT_MS
import com.notdxbi.dxbi.tv.playback.VeraMediaType
import com.notdxbi.dxbi.tv.playback.VeraPlayTiming
import com.notdxbi.dxbi.tv.playback.VeraQualities
import com.notdxbi.dxbi.tv.playback.VeraSeekMode
import com.notdxbi.dxbi.tv.playback.VeraStreamHeaderInterceptor
import com.notdxbi.dxbi.tv.playback.VeraMediaGuard
import com.notdxbi.dxbi.tv.phone.VeraPlayAnswer
import com.notdxbi.dxbi.tv.playback.VeraSubtitleClean
import com.notdxbi.dxbi.tv.playback.VeraDolbyVision
import com.notdxbi.dxbi.tv.playback.VeraAudioRenderers
import com.notdxbi.dxbi.tv.playback.VeraChapter
import com.notdxbi.dxbi.tv.playback.VeraChapters
import com.notdxbi.dxbi.tv.playback.VeraExtractors
import com.notdxbi.dxbi.tv.playback.VeraLateSubs
import com.notdxbi.dxbi.tv.playback.VeraMediaCodecAudioRenderer
import com.notdxbi.dxbi.tv.playback.VeraOwnText
import com.notdxbi.dxbi.tv.playback.VeraStandbySlots
import com.notdxbi.dxbi.tv.playback.VeraTextSwitch
import com.notdxbi.dxbi.tv.playback.VeraTrackSelector
import com.notdxbi.dxbi.tv.playback.VeraFrameClock
import com.notdxbi.dxbi.tv.playback.VeraSignLines
import com.notdxbi.dxbi.tv.playback.VeraSignStage
import com.notdxbi.dxbi.tv.playback.VeraSubtitleLayer
import com.notdxbi.dxbi.tv.playback.VeraSubtitles
import com.notdxbi.dxbi.tv.playback.VeraLeadOutput
import com.notdxbi.dxbi.tv.playback.VeraSubtitleFile
import com.notdxbi.dxbi.tv.playback.VeraSubtitleLead
import com.notdxbi.dxbi.tv.playback.veraBlamesConnection
import com.notdxbi.dxbi.tv.playback.veraHttpStatus
import com.notdxbi.dxbi.tv.playback.VeraGestures
import com.notdxbi.dxbi.tv.playback.veraJump
import com.notdxbi.dxbi.tv.playback.veraKeepScreenOn
import com.notdxbi.dxbi.tv.playback.veraStep

/**
 * The native player: plays the stream Stremio picked (MKV, HEVC, HDR and surround sound included,
 * as far as the TV's hardware can), with the addons' subtitles. Reports its position back so the
 * watch progress is kept.
 */
@OptIn(UnstableApi::class)
class PlayerActivity : AppCompatActivity() {

    private lateinit var playerView: PlayerView
    private lateinit var controls: Controls
    private var extras: PlayerHooks? = null
    // the subtitles' size (Stremio's setting), put back after the phone app's small window's bigger one
    private var subtitleSize = SubtitleView.DEFAULT_TEXT_SIZE_FRACTION
    // Vera: draws the signs of an ASS file, and keeps the dialogue off them
    private var subtitleLayer: VeraSubtitleLayer? = null
    private val signLines = VeraSignLines()
    private var signStage: VeraSignStage? = null
    private lateinit var zoom: PictureZoom
    private var party = false
    // Vera (REV 128): whether this viewer hosts the watch party. A guest follows the host's episode: no Next of
    // their own (button, credits pill, Up next card, ending into the next episode); the host still moves everyone on
    private var partyHost = false
    private val guestInParty: Boolean get() = party && !partyHost
    private val partyTick = object : Runnable {
        override fun run() {
            val exo = player ?: return
            val duration = exo.duration.takeIf { it != C.TIME_UNSET } ?: 0L
            PlaybackBus.listener?.onPartyTick(exo.currentPosition, duration, !exo.playWhenReady, exo.playbackState == Player.STATE_BUFFERING || extras?.waiting == true, exo.playbackParameters.speed, veraPlaybackId)
            handler.postDelayed(this, 500)
        }
    }
    private val hideToast = Runnable { seekFlash.visibility = View.GONE }

    /** The page's watch party: plays, pauses and seeks with everyone, and says what's happening */
    fun control(json: String) {
        val exo = player ?: return
        val c = JSONObject(json)
        val pid = c.optString("playbackId")
        if (!matchesPlaybackId(pid)) return
        when (c.optString("cmd")) {
            "play" -> exo.play()
            "pause" -> {
                if (exo.playWhenReady) partyPausedAt = android.os.SystemClock.elapsedRealtime()
                exo.pause()
                handler.removeCallbacks(keepScreenLater)
                handler.postDelayed(keepScreenLater, PARTY_WAIT_MS)
            }
            "seek" -> exo.seekTo(c.optLong("ms"))
            "rate" -> exo.setPlaybackSpeed(c.optDouble("rate", 1.0).toFloat())
            "close" -> {
                if (pid.isNotEmpty() && pid != veraPlaybackId) return
                finishWith()
            }
            "party" -> {
                val wasGuest = guestInParty
                val on = c.optBoolean("on")
                partyHost = on && c.optBoolean("host", false)
                if (on != party) {
                    party = on
                    handler.removeCallbacks(partyTick)
                    if (on) handler.post(partyTick)
                }
                if (::controls.isInitialized) {
                    controls.party(on, c.optString("code"), c.optJSONArray("people")?.let { list -> (0 until list.length()).map { list.optString(it) } } ?: emptyList())
                    controls.setHasNext(hasNext && !guestInParty, nextTitle)
                }
                if (guestInParty) {
                    upNextDismissed = false
                    upNextOpenedAt = C.TIME_UNSET
                    hideUpNext()
                    updateSkip()
                }
                if (wasGuest && !guestInParty && exo.playbackState == Player.STATE_ENDED) finishWith(ended = true)
            }
            // Vera (REV 128): the next episode, known after the player opened ({next: {title, thumbnail}}, null: none)
            "next" -> {
                // (REV 129: a late answer for another playback, even before this one knows its id, is not ours)
                if (pid.isNotEmpty() && pid != veraPlaybackId) return
                val next = c.optJSONObject("next")
                hasNext = next != null
                nextTitle = next?.optString("title").orEmpty()
                nextArt = next?.optString("thumbnail").orEmpty()
                if (next == null) {
                    upNextSeconds = 0
                    upNextDismissed = false
                    upNextOpenedAt = C.TIME_UNSET
                    hideUpNext()
                } else if (upNextSeconds <= 0) {
                    upNextSeconds = veraStreamJson.optString("upNext", "10").toIntOrNull() ?: 0
                }
                if (::controls.isInitialized) controls.setHasNext(hasNext && !guestInParty, nextTitle)
                if (next != null && ::controls.isInitialized) updateUpNext()
            }
            // Vera: skip times that came after the player opened (Stremio's own: VeraSkipGaps.kt), for the
            // parts it has no times for. Stremio's ("source": "stremio") come last whichever answers first:
            // TheIntroDB's or AniSkip's, coming after them, take their place (VeraSkipGaps.kt's order)
            "skips" -> {
                val source = if (c.optString("source") == "stremio") VeraSkipSource.STREMIO else VeraSkipSource.PRIMARY
                val list = c.optJSONArray("list")
                val incoming = if (list == null) emptyList() else (0 until list.length()).mapNotNull { i ->
                    val o = list.optJSONObject(i) ?: return@mapNotNull null
                    Segment(o.optString("type"), o.optDouble("start", 0.0), if (o.isNull("end")) -1.0 else o.optDouble("end", -1.0))
                }
                veraMergeSkips(segments, veraSkipSources, incoming, source)?.let { (merged, types) ->
                    segments = merged
                    for (t in types) veraSkipSources[t] = source
                    val dur = player?.duration ?: C.TIME_UNSET
                    if (dur != C.TIME_UNSET && dur > 0L) pushValidSkips(dur)
                    // (Vera, REV 128: the page's Play Next gets the credits start now, not at the next progress)
                    if (incoming.any { it.type == "credits" }) report()
                }
            }
            "subtitles" -> {
                val attachedUrls = currentSubtitles.map { it.uri.toString() }.toSet()
                val haveUrls = lateSubtitles.map { it.url }.toMutableSet()
                val list = c.optJSONArray("list")
                val more = if (list == null) emptyList() else (0 until list.length()).mapNotNull { i ->
                    val o = list.optJSONObject(i) ?: return@mapNotNull null
                    val u = o.optString("url").takeIf { it.isNotEmpty() } ?: return@mapNotNull null
                    if (u in attachedUrls || !haveUrls.add(u)) return@mapNotNull null
                    LateSubtitle(
                        url = u,
                        lang = o.optString("lang"),
                        label = o.optString("label").ifEmpty { o.optString("lang") },
                        source = o.optString("source", "addon"),
                        start = o.optBoolean("start"),
                    )
                }
                if (more.isNotEmpty()) {
                    lateSubtitles = lateSubtitles + more
                    if (::controls.isInitialized) controls.lateSubtitlesUpdated(lateSubtitles)
                }
            }
            "toast" -> {
                seekFlash.text = c.optString("text")
                seekFlash.visibility = View.VISIBLE
                handler.removeCallbacks(hideToast)
                handler.postDelayed(hideToast, 3500)
            }
        }
    }

    // Vera: when the watch party paused this player (elapsedRealtime; 0: it didn't, or it plays again)
    private var partyPausedAt = 0L
    private val keepScreenLater = Runnable { keepScreen() }

    /** Vera (phone): the screen stays on only while there's something to watch or wait for (VeraKeepScreen.kt) */
    private fun keepScreen() {
        val exo = player
        val state = exo?.playbackState
        val on = veraKeepScreenOn(
            phone = BuildConfig.PHONE_UI && phone,
            closed = closed,
            starting = awaitingNextToken > 0 || nextLaunch != null || (exo == null && !closed),
            playWhenReady = exo?.playWhenReady == true,
            loadingOrReady = state == Player.STATE_BUFFERING || state == Player.STATE_READY,
            reconnecting = extras?.waiting == true,
            partyWaiting = party && partyPausedAt > 0L && android.os.SystemClock.elapsedRealtime() - partyPausedAt < PARTY_WAIT_MS,
        )
        val flag = WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
        if (on) window.addFlags(flag) else window.clearFlags(flag)
    }

    private val sound = SoundMode()
    @Volatile private var subtitleDelayMs = 0L
    /** Vera: subtitles that sync themselves show by this one (VeraSubtitleLead.kt) */
    @Volatile private var subtitleLead: VeraSubtitleLead? = null
    /** Where the subtitles' files are read from, as the player reads them */
    private var subtitleSource: androidx.media3.datasource.DataSource.Factory? = null
    /** How much later than its file says a subtitle shows at [videoMs] */
    private fun subtitlesLateMs(videoMs: Long): Long = subtitleDelayMs + (subtitleLead?.let { videoMs - it.at(videoMs * 1000) / 1000 } ?: 0)
    /** What draws the subtitles, one for each player */
    private val texts = java.util.concurrent.CopyOnWriteArrayList<DelayedText>()
    private val refreshSubtitles = Runnable { if (texts.any { it.needsSeek }) player?.let { it.seekTo(it.currentPosition) } }
    // Up next: what's after this episode, how long the card counts down (0: never), the card's state
    private var hasNext = false
    private var nextTitle = ""
    private var nextArt = ""
    private var loadedNextArtUrl = ""
    private var loadingNextArtUrl = ""
    private var upNextSeconds = 0
    private var upNextLeft = 0
    // Vera (REV 129): the ring's whole for the card showing now (never longer than what's left to play)
    private var upNextTotal = 0
    private var upNextShowing = false
    private var upNextDismissed = false
    // Vera (REV 131): position where Up Next opened, kept across hideUpNext() so late "skips" can't re-open after Watch credits
    private var upNextOpenedAt = C.TIME_UNSET
    // Vera: how long before the end the card comes when the episode has no credit times (0: no card)
    private var veraCardMs = 50_000L
    private lateinit var upNextCard: View
    private val upNextCount = object : Runnable {
        override fun run() {
            val exo = player ?: return
            if (!upNextShowing) return
            val counting = exo.isPlaying && (!::controls.isInitialized || controls.upNextCanShow)
            if (counting) upNextLeft--
            if (::controls.isInitialized && controls.drawsOverlays) {
                controls.upNextState(true, nextTitle, nextArt, upNextLeft.coerceAtLeast(0), upNextTotal, { finishWith(ended = true, next = true) }) {
                    upNextDismissed = true
                    hideUpNext()
                }
            } else {
                findViewById<TextView>(R.id.up_next_count).text = upNextLeft.coerceAtLeast(0).toString()
            }
            if (upNextLeft <= 0) finishWith(ended = true, next = true) else handler.postDelayed(this, 1000)
        }
    }

    private inner class Renderers : DefaultRenderersFactory(this) {
        override fun buildTextRenderers(context: android.content.Context, output: TextOutput, outputLooper: Looper, extensionRendererMode: Int, out: ArrayList<Renderer>) {
            val layer = subtitleLayer
            val onScreen = Handler(outputLooper)
            val cleanOutput = VeraLeadOutput({ cueGroup -> output.onCues(layer?.show(cueGroup) ?: cueGroup) }, { onScreen.post(it) }) { subtitleLead }
            val own = ArrayList<Renderer>()
            super.buildTextRenderers(context, cleanOutput, outputLooper, extensionRendererMode, own)
            for (renderer in own) out += DelayedText(renderer, signStage, output = cleanOutput) { subtitleDelayMs * 1000 }.also(texts::add)
        }

        // Vera (TV): picture and sound wait while the TV changes to the film's frame rate (VeraFilmDisplay)
        override fun buildVideoRenderers(context: android.content.Context, extensionRendererMode: Int,
            mediaCodecSelector: androidx.media3.exoplayer.mediacodec.MediaCodecSelector, enableDecoderFallback: Boolean, eventHandler: Handler,
            eventListener: androidx.media3.exoplayer.video.VideoRendererEventListener, allowedVideoJoiningTimeMs: Long, out: ArrayList<Renderer>) {
            val own = ArrayList<Renderer>()
            super.buildVideoRenderers(context, extensionRendererMode, mediaCodecSelector, enableDecoderFallback, eventHandler, eventListener, allowedVideoJoiningTimeMs, own)
            own.mapTo(out) { extras?.held(it) ?: it }
        }

        // Vera (REV 77): on a phone, Dolby Digital Plus and its Atmos form go to the FFmpeg decoder: the phone's own failed
        // every Atmos stream on a test phone. Formats without a decoder here still pass through to a receiver.
        override fun buildAudioRenderers(context: android.content.Context, extensionRendererMode: Int,
            mediaCodecSelector: androidx.media3.exoplayer.mediacodec.MediaCodecSelector, enableDecoderFallback: Boolean,
            audioSink: AudioSink, eventHandler: Handler, eventListener: androidx.media3.exoplayer.audio.AudioRendererEventListener,
            out: ArrayList<Renderer>) {
            val selector = if (!phone || !androidx.media3.decoder.ffmpeg.FfmpegLibrary.isAvailable()) mediaCodecSelector else androidx.media3.exoplayer.mediacodec.MediaCodecSelector { mimeType, secure, tunneling ->
                if (mimeType == MimeTypes.AUDIO_E_AC3 || mimeType == MimeTypes.AUDIO_E_AC3_JOC) emptyList()
                else mediaCodecSelector.getDecoderInfos(mimeType, secure, tunneling)
            }
            // (Media3's own with the same settings, but it leaves the slots of borrowed sound to FFmpeg)
            val own = VeraAudioRenderers { VeraMediaCodecAudioRenderer(context, codecAdapterFactory, selector, enableDecoderFallback, eventHandler, eventListener, audioSink) }
            super.buildAudioRenderers(context, extensionRendererMode, selector, enableDecoderFallback, audioSink, eventHandler, eventListener, own)
            own.mapTo(out) { extras?.held(it) ?: it }
        }

        override fun buildAudioSink(context: android.content.Context, enableFloatOutput: Boolean, enableAudioTrackPlaybackParams: Boolean): AudioSink =
            DefaultAudioSink.Builder(context)
                .setEnableFloatOutput(false) // (Dialogue boost works on 16-bit sound)
                .setEnableAudioTrackPlaybackParams(enableAudioTrackPlaybackParams)
                .setAudioProcessors(listOfNotNull(extras?.soundShift, sound).toTypedArray())
                .build().let { extras?.soundOutput(it) ?: it }
    }

    private val phone get() = (getSystemService(UI_MODE_SERVICE) as android.app.UiModeManager).currentModeType != Configuration.UI_MODE_TYPE_TELEVISION &&
        !packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK)
    private lateinit var clock: TextView
    private var showClock = true
    private lateinit var seekFlash: TextView
    private var player: ExoPlayer? = null
    private val handler = Handler(Looper.getMainLooper())
    private var closed = false
    private var lastError: String? = null
    private var lastText: List<String?> = emptyList()
    private var initialAutoTextPending = false
    private var skipNextTextSeek = false
    private var pendingSelectSubId: String? = null
    @Volatile private var canonicalUrl: String = ""
    @Volatile private var resolvedHintUrl: String? = null
    private var detectedMimeType: String? = null
    private var pausedWhileProbing = false
    /** The subtitle files Media3 has as tracks of the video: none when [textSwitch] turns them on */
    private var currentSubtitles: List<MediaItem.SubtitleConfiguration> = emptyList()
    /** The other ones: those that came later, and with [textSwitch] all there are */
    private var lateSubtitles: List<LateSubtitle> = emptyList()
    private val lateSubs = VeraLateSubs()
    /** Turns a subtitle file on while the video plays on; null for HLS and DASH, whose tracks Vera doesn't hand out */
    private var textSwitch: VeraTextSwitch? = null
    private var keptText: ((String?) -> Boolean)? = null
    private val externalSubtitleUrls: MutableSet<String> =
        java.util.Collections.newSetFromMap(java.util.concurrent.ConcurrentHashMap())

    private val reportProgress = object : Runnable {
        override fun run() {
            report()
            handler.postDelayed(this, PROGRESS_INTERVAL_MS)
        }
    }
    private val hideFlash = Runnable { seekFlash.visibility = View.GONE }

    // Skip intro / recap / credits: the episode's times (seconds; end -1 = to the end), whether dx.bi
    // skips by itself ("intro": intros and recaps, "all": credits too), and which were skipped already
    private var segments: List<Segment> = emptyList()
    private var lastPushedSkips: List<Segment>? = null
    // Vera (REV 131): only auto-skip open-ended credits once playback has been observed before them
    private var creditsArmed = false
    // Vera (REV 131): silent unsupported video track (e.g. VC-1, MPEG-2) caught on track selection
    private var unsupportedVideoReported = false
    private var unsupportedVideoMime: String? = null
    // Vera: skip source rank per part (PRIMARY > STREMIO > CHAPTERS; ChaptersSpec.lean)
    private val veraSkipSources = mutableMapOf<String, VeraSkipSource>()
    private var chapters: List<VeraChapter> = emptyList()
    private var lastPushedChapters: List<VeraChapter>? = null
    private var appliedChapterDuration = -1L
    private var veraExtractorsRef: VeraExtractors? = null
    private var autoSkip = "off"
    // Vera (REV 140): Skip credits is opt-in (Settings → Episodes → Skip credits button); the credits still mark the
    // bar, start Up next and count the episode watched, and Skip automatically's "all" still skips them
    private var skipCredits = false
    private val autoSkipped = mutableSetOf<Segment>()
    /** Vera: those skipped, by the button or not: the jump can land a little before their end */
    private val skippedParts = mutableSetOf<Segment>()
    private var showing: Segment? = null
    private lateinit var skipButton: TextView
    // A torrent played on the TV itself: how it's going, while the picture waits for it
    private var torrent = false
    private val torrentStatus = object : Runnable {
        override fun run() {
            val exo = player
            val waiting = exo == null || exo.playbackState == Player.STATE_BUFFERING || exo.playbackState == Player.STATE_IDLE
            val text = if (torrent && waiting) TorrentEngine.status() else null
            if (text != null) {
                seekFlash.text = text
                seekFlash.visibility = View.VISIBLE
            } else if (seekFlash.text.contains("peer") || seekFlash.text.startsWith("Finding")) {
                seekFlash.visibility = View.GONE
            }
            handler.postDelayed(this, 700)
        }
    }
    private val updateClock = object : Runnable {
        override fun run() {
            val exo = player
            if (exo != null) {
                val format = android.text.format.DateFormat.getTimeFormat(this@PlayerActivity)
                val left = if (exo.duration > 0) ((exo.duration - exo.currentPosition) / exo.playbackParameters.speed).toLong() else 0L
                val now = System.currentTimeMillis()
                clock.text = format.format(now) + if (left > 0) " · Ends at ${format.format(now + left)}" else ""
            }
            handler.postDelayed(this, 1000)
        }
    }
    private val checkSkip = object : Runnable {
        override fun run() {
            player?.let { controls.tracks.replayPosition(it.currentPosition) }
            updateSkip()
            updateUpNext()
            if (upNextShowing && ::controls.isInitialized && !controls.drawsOverlays && ::upNextCard.isInitialized) {
                if (!controls.upNextCanShow) {
                    upNextCard.visibility = View.GONE
                } else if (upNextLeft > 0 && upNextCard.visibility != View.VISIBLE) {
                    upNextCard.visibility = View.VISIBLE
                    findViewById<View>(R.id.up_next_play).requestFocus()
                }
            }
            handler.postDelayed(this, 500)
        }
    }

    // Vera (phone): made again after a restart, with the video playing on in another app (its answer is on its way)
    private var awaitingElsewhere = false

    private fun leaveAfterRestart() {
        // (alone in its task, as after the small window: the app's start rather than nothing)
        if (isTaskRoot) {
            val start = packageManager.getLaunchIntentForPackage(packageName)?.component
                ?: android.content.ComponentName(this, MainActivity::class.java)
            startActivity(android.content.Intent.makeMainActivity(start).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))
        }
        finish()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Vera (phone): rebuilt after Android closed the app in the background (the saved process isn't this one),
        // this player has lost its page and its place: it closes (without telling the page anything)
        if (BuildConfig.PHONE_UI && savedInstanceState != null && savedInstanceState.getString("vera.run") != "${android.os.Process.myPid()}:${android.os.Process.getStartUptimeMillis()}") {
            closed = true
            // (its video went on in another app: that app's answer comes just before onResume, which closes this then)
            if (savedInstanceState.getBoolean("vera.elsewhere")) {
                awaitingElsewhere = true
                Phone.awaitElsewhere(this, intent.getStringExtra(EXTRA_STREAM) ?: "{}")
                return
            }
            leaveAfterRestart()
            return
        }
        if (savedInstanceState?.getBoolean("vera.closed") == true) {
            closed = true
            finish()
            return
        }
        if (intent.getBooleanExtra(EXTRA_SEAMLESS, false)) {
            if (Build.VERSION.SDK_INT >= 34) {
                overrideActivityTransition(OVERRIDE_TRANSITION_OPEN, 0, 0)
            } else {
                @Suppress("DEPRECATION")
                overridePendingTransition(0, 0)
            }
        }
        // Phones play full screen sideways (either way round), unless the viewer chose
        // Vera settings → Player → Turn with my phone; TVs stay landscape
        // Vera: the phone's player turns with the phone from its first frame, as PhoneControls.kt then keeps
        // it (FULL_USER: only while the phone's auto-rotate is on, never past its rotation lock); TVs stay landscape.
        // With the lock on, a way picked with the upright/sideways button carries over to the next episode's player.
        if (phone) {
            val locked = android.provider.Settings.System.getInt(contentResolver, android.provider.Settings.System.ACCELEROMETER_ROTATION, 1) == 0
            val carried = heldOrientation.takeIf { incomingHandoffToken > 0 && locked }
            if (carried == null) heldOrientation = null
            requestedOrientation = carried ?: ActivityInfo.SCREEN_ORIENTATION_FULL_USER
        }
        keepScreen()
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            hide(WindowInsetsCompat.Type.systemBars())
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
        setContentView(R.layout.activity_player)
        playerView = findViewById(R.id.player_view)
        signStage = VeraSignStage.create(this, signLines, ::subtitlesLateMs)
        subtitleLayer = playerView.subtitleView?.let { VeraSubtitleLayer(it, subtitleClock, signStage) }
        clock = findViewById(R.id.clock)
        seekFlash = findViewById(R.id.seek_flash)
        skipButton = findViewById(R.id.skip_button)
        skipButton.setOnClickListener { doSkip() }

        val stream = JSONObject(intent.getStringExtra(EXTRA_STREAM) ?: "{}")
        veraStreamJson = stream
        val offline = stream.optString("offline").isNotEmpty()
        if (incomingHandoffToken > 0 && savedInstanceState == null && !PlaybackBus.registerHandoff(incomingHandoffToken)) {
            staleHandoff = true
            closed = true
            finish()
            return
        }
        val cancelledBeforeLaunch = savedInstanceState == null && PlaybackBus.isCoverCancelled(startingToken)
        if (cancelledBeforeLaunch || (veraPlaybackId.isNotEmpty() && !offline && !PlaybackBus.ownsPlayback(veraPlaybackId))) {
            closed = true
            if (!offline && cancelledBeforeLaunch) {
                PlaybackBus.closed(stream.optLong("startMs"), 0L, ended = false, error = null, playbackId = veraPlaybackId)
            }
            PlaybackBus.completeHandoff(incomingHandoffToken, seamless = false)
            finish()
            return
        }
        // dx.bi for phones: its controls, gestures, small window and downloads (none in dx.bi TV)
        extras = Phone.player(host, stream)
        segments = stream.optJSONArray("skips")?.let { list ->
            (0 until list.length()).mapNotNull { i ->
                val o = list.optJSONObject(i) ?: return@mapNotNull null
                val type = o.optString("type")
                if (type !in setOf("intro", "recap", "credits")) return@mapNotNull null
                Segment(type, o.optDouble("start", 0.0), if (o.isNull("end")) -1.0 else o.optDouble("end", -1.0))
            }
        } ?: emptyList()
        veraSkipSources.clear()
        for (s in segments) veraSkipSources[s.type] = VeraSkipSource.PRIMARY
        autoSkip = stream.optString("autoSkip", "off")
        skipCredits = stream.optBoolean("skipCredits", false)
        showClock = stream.optBoolean("clock", true)
        torrent = stream.optBoolean("torrent", false)
        findViewById<TextView>(R.id.title).text = stream.optString("title")
        findViewById<TextView>(R.id.subtitle).apply {
            text = stream.optString("subtitle")
            visibility = if (text.isNullOrEmpty()) View.GONE else View.VISIBLE
        }

        stream.optJSONObject("subtitleStyle")?.let { styleSubtitles(it) }

        val url = stream.optString("url")
        if (url.isEmpty()) {
            finishWith(error = "no stream address")
            return
        }
        canonicalUrl = url
        val guard = VeraMediaGuard(stream)
        if (!guard.permits(stream)) {
            finishWith(error = VeraPlayAnswer.DENIED_MESSAGE)
            return
        }

        // Addons can ask for headers on their links (Stremio's proxyHeaders)
        val headers = mutableMapOf<String, String>()
        stream.optJSONObject("headers")?.let { h -> h.keys().forEach { k -> headers[k] = h.optString(k) } }
        val hint = stream.optString("resolvedUrl").takeIf { it.isNotEmpty() }
        if (hint != null && url.startsWith("http", ignoreCase = true) && !torrent) {
            val u0 = url.toHttpUrlOrNull()
            val u1 = hint.toHttpUrlOrNull()
            if (u0 != null && u1 != null && (headers.isEmpty() || VeraHttp.isSameOrigin(u0, u1))) {
                resolvedHintUrl = hint
            }
        }
        val preProbedMime = stream.optString("mimeType").ifEmpty { null }
        detectedMimeType = VeraMediaType.of(url, contentType = preProbedMime, resolvedUrl = resolvedHintUrl)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            // Back leaves the player straight away (the position is kept)
            override fun handleOnBackPressed() {
                if (awaitingNextToken > 0 || nextLaunch != null) {
                    cancelAwaitingNext()
                    return
                }
                if (!::controls.isInitialized) {
                    finishWith(positionMs = stream.optLong("startMs", 0L).coerceAtLeast(0L))
                    return
                }
                if (!controls.closePanel()) finishWith()
            }
        })

        val startMs = savedInstanceState?.getLong("vera.position", stream.optLong("startMs")) ?: stream.optLong("startMs")
        val hasConcretePreProbe = preProbedMime != null && (
            detectedMimeType != null ||
                preProbedMime.startsWith("video/", ignoreCase = true) ||
                preProbedMime.startsWith("audio/", ignoreCase = true)
            )
        val shouldProbeMime = detectedMimeType == null &&
            !hasConcretePreProbe &&
            !stream.optBoolean("veraProbed", false) &&
            !offline &&
            !torrent &&
            extras?.isLocal != true &&
            url.startsWith("http", ignoreCase = true) &&
            VeraMediaType.needsProbe(url, resolvedHintUrl)

        if (shouldProbeMime) {
            notifyFirstDraw()
            val probeStartNs = System.nanoTime()
            val allowLoopback = VeraHttp.isLoopbackUrl(url)
            VeraHttp.probeStreamAsync(url, headers, timeoutMs = 3000, allowLoopback = allowLoopback) { res ->
                val elapsedMs = (System.nanoTime() - probeStartNs) / 1_000_000L
                runOnUiThread {
                    if (closed || isFinishing || isDestroyed) return@runOnUiThread
                    if (veraPlaybackId.isNotEmpty() && !offline && !PlaybackBus.ownsPlayback(veraPlaybackId)) {
                        closed = true
                        PlaybackBus.completeHandoff(incomingHandoffToken, seamless = false)
                        finish()
                        return@runOnUiThread
                    }
                    val probedResolved = res.resolvedUrl?.takeIf { it.isNotEmpty() }
                    if (!guard.permits(probedResolved)) {
                        finishWith(error = VeraPlayAnswer.DENIED_MESSAGE)
                        return@runOnUiThread
                    }
                    if (probedResolved != null && resolvedHintUrl == null) {
                        val u0 = url.toHttpUrlOrNull()
                        val u1 = probedResolved.toHttpUrlOrNull()
                        if (u0 != null && u1 != null && (headers.isEmpty() || VeraHttp.isSameOrigin(u0, u1))) {
                            resolvedHintUrl = probedResolved
                            stream.put("resolvedUrl", probedResolved)
                        }
                    }
                    detectedMimeType = VeraMediaType.of(
                        url,
                        contentType = res.type.ifEmpty { null },
                        head = res.start,
                        resolvedUrl = probedResolved ?: resolvedHintUrl,
                    )
                    if (res.status in 200..299) stream.put("veraProbed", true)
                    val concreteMime = detectedMimeType
                        ?: res.type.substringBefore(';').trim().lowercase().takeIf { it.startsWith("video/") || it.startsWith("audio/") }
                    concreteMime?.let { stream.put("mimeType", it) }
                    android.util.Log.i(
                        "VeraPlayer",
                        "extensionless probe ${elapsedMs}ms status=${res.status} mime=${detectedMimeType ?: "progressive"}",
                    )
                    startPlayback(stream, url, headers, startMs)
                }
            }
            return
        }
        startPlayback(stream, url, headers, startMs)
    }

    private fun startPlayback(
        stream: JSONObject,
        url: String,
        headers: Map<String, String>,
        startMs: Long,
    ) {
        // Vera: as the TV showed them, when the video comes back from there (Cast.watchOnPhone)
        subtitleDelayMs = stream.optLong("veraHandoffSubtitleDelayMs")
        externalSubtitleUrls.clear()
        stream.optJSONArray("subtitles")?.let { list ->
            for (i in 0 until list.length()) {
                val subUrl = list.optJSONObject(i)?.optString("url").orEmpty()
                if (subUrl.isNotEmpty()) VeraStreamHeaderInterceptor.recordSubtitleUrl(externalSubtitleUrls, subUrl)
            }
        }
        val defaultUserAgent = "dxbi-tv/${BuildConfigVersion.name(this)}"
        val streamHeaderInterceptor = VeraStreamHeaderInterceptor(
            streamOrigin = url.toHttpUrlOrNull(),
            rawHeaders = headers,
            defaultUserAgent = defaultUserAgent,
            subtitleUrls = externalSubtitleUrls,
        )
        val http = VeraHttp.streamClientBuilder()
            .connectTimeout(20, TimeUnit.SECONDS)
            // a torrent's first bytes wait for its details and first pieces to come from peers
            .readTimeout(if (torrent) 150L else 30L, TimeUnit.SECONDS)
            .followRedirects(true)
            .addNetworkInterceptor(VeraMediaGuard(stream))
            .addNetworkInterceptor(streamHeaderInterceptor)
            // Vera (REV 88, phone): shorter waits and fresh connections for a stream (VeraPlayback.kt)
            .let { extras?.http(it) ?: it.build() }
        // Stream proxyHeaders are scoped in streamHeaderInterceptor: full headers on same-origin media,
        // harmless-only (Referer/Origin/User-Agent/Accept/Accept-Language) on cross-origin CDNs, and none on subtitles or HTTPS->HTTP downgrades.
        val online = OkHttpDataSource.Factory(http)
            .setUserAgent(defaultUserAgent)
        val onlineWithHint = if (resolvedHintUrl != null) {
            ResolvingDataSource.Factory(online) { spec ->
                val target = resolvedHintUrl
                if (target != null && spec.uri.toString() == canonicalUrl) {
                    spec.buildUpon().setUri(Uri.parse(target)).build()
                } else {
                    spec
                }
            }
        } else {
            online
        }
        val dataSource = extras?.dataSource(onlineWithHint) ?: onlineWithHint

        // The TV's own decoders first, falling back to software ones when a format isn't supported
        val renderers = Renderers()
            .setEnableDecoderFallback(true)
            .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_ON)

        subtitleSource = dataSource
        val veraExtractors = VeraExtractors(signStage?.let { it::font }, extras?.listener, onChapters = { found ->
            runOnUiThread {
                if (closed || isFinishing || isDestroyed) return@runOnUiThread
                onChapters(found)
            }
        }, onFrameTime = extras?.frameTime, showsDv7 = { VeraDolbyVision.shows7(this, it) }).also { veraExtractorsRef = it }
        val veraSources = DefaultMediaSourceFactory(dataSource, veraExtractors)
            .setSubtitleParserFactory(VeraSubtitleClean.parserFactory(signs = true, lines = signLines.takeIf { signStage != null }))
        if (resolvedHintUrl != null) {
            veraSources.setLoadErrorHandlingPolicy(object : DefaultLoadErrorHandlingPolicy() {
                override fun getRetryDelayMsFor(info: LoadErrorHandlingPolicy.LoadErrorInfo): Long {
                    if (info.loadEventInfo.dataSpec.uri.toString() == canonicalUrl && host.consumeResolvedHint(canonicalUrl) != null) {
                        return 0L
                    }
                    return super.getRetryDelayMsFor(info)
                }
            })
        }
        val am = getSystemService(android.app.ActivityManager::class.java)
        val lowRam = am?.isLowRamDevice == true
        val audioBudget = VeraOwnText.defaultAudioBudget(tv = !phone, lowRam = lowRam)
        val activeAudioBudget = VeraOwnText.defaultActiveAudioBudget(tv = !phone, lowRam = lowRam)
        val ownText = VeraOwnText(
            veraSources,
            veraExtractors,
            audioBudgetBytes = audioBudget,
            activeAudioBudgetBytes = activeAudioBudget,
            requireMultipleAudio = BorrowRules.tvRequireMultipleAudio(isTv = !phone, borrowPossible = extras?.borrowed?.possible == true),
            lateSubs = lateSubs,
            delayUs = { subtitleDelayMs * 1000 },
            mayReloadText = { !controls.tracks.replayingSubtitles },
        ) { runOnUiThread { extras?.reloading() } }
        keptText = ownText::keepsText
        val exo = ExoPlayer.Builder(this, renderers)
            .setTrackSelector(VeraTrackSelector(this))
            .setMediaSourceFactory(extras?.sources(ownText) ?: ownText)
            // Vera (REV 88, phone): a stream's buffers, and its retries for its own link (VeraPlayback.kt)
            .also { extras?.player(it, veraSources) }
            .setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build(), true)
            .setHandleAudioBecomingNoisy(true)
            .setSeekBackIncrementMs(SEEK_STEP_MS)
            .setSeekForwardIncrementMs(SEEK_STEP_MS)
            .setStuckPlayingDetectionTimeoutMs(Int.MAX_VALUE)
            .setStuckPlayingNotEndingTimeoutMs(Int.MAX_VALUE)
            .setStuckSuppressedDetectionTimeoutMs(Int.MAX_VALUE)
            .build()
        player = exo
        playerView.player = exo
        exo.setVideoFrameMetadataListener(frameClock)
        val accent = try { Color.parseColor(stream.optString("accent")) } catch (_: Exception) { Color.parseColor("#E5A93C") }
        zoom = PictureZoom(playerView)
        subtitlesOnScreen()
        val next = stream.optJSONObject("next")
        hasNext = next != null
        nextTitle = next?.optString("title").orEmpty()
        nextArt = next?.optString("thumbnail").orEmpty()
        upNextSeconds = if (next == null) 0 else stream.optString("upNext", "10").toIntOrNull() ?: 0
        veraCardMs = stream.optLong("nextCardMs", 50_000L)
        upNextCard = findViewById(R.id.up_next)
        // Vera (REV 128): a player opened inside a watch party knows it (and whether it hosts) from the start
        party = stream.optBoolean("party", false)
        partyHost = party && stream.optBoolean("partyHost", false)
        controls = extras?.controls(exo, sound, zoom, accent, next != null, showClock)
            // (Vera: the remote's controls get the stream for Quality and the remembered choices, VeraPlayerPrefs;
            // a phone's PhoneControls come from extras and keep their own)
            ?: PlayerControls(this, playerView, exo, sound, zoom, ::shiftSubtitles, accent, clock.takeIf { showClock }, next != null, ::seek, { PlaybackBus.listener?.onPartyLeave() }, { go -> finishWith(next = go) },
                stream = stream, onUserSubtitleAction = host::userSubtitleAction, standbyFormat = host::standbyFormat, borrowed = extras?.borrowed) { sub ->
                attachLateSubtitlesAndSelect(sub, lateSubtitles)
            }
        replacedPlayer = PlaybackBus.player?.takeIf { it !== this && !it.isClosing }
        // If notifyFirstDraw() already committed a frame while the extensionless probe ran, finish the
        // replaced player immediately instead of leaving it covered behind us in the back stack.
        replacedPlayer?.veraReplaced(torrent, keepWindow = !firstDrawReported)
        if (firstDrawReported) replacedPlayer = null
        PlaybackBus.player = this
        PlaybackBus.onPlayerRegistered(veraPlaybackId)
        if (PlaybackBus.takeQueuedClose(veraPlaybackId)) {
            finishWith(positionMs = stream.optLong("startMs", 0L).coerceAtLeast(0L))
            return
        }
        extras?.started(exo, controls)
        if (guestInParty) controls.setHasNext(false, nextTitle)
        fitControls()
        findViewById<View>(R.id.up_next_play).setOnClickListener { finishWith(ended = true, next = true) }
        findViewById<View>(R.id.up_next_cancel).setOnClickListener {
            upNextDismissed = true
            hideUpNext()
        }

        // Subtitles start in Stremio's subtitle language (Settings → Player) when "Subtitles when a video starts"
        // is Always: the page sends that language, and marks the subtitle file to start with. Otherwise the player
        // is told none here: PlayerTrackController turns one on once it knows the audio isn't in the viewer's
        // language (the default), or keeps them off.
        // Files with several audio tracks (dual-audio releases) start in Stremio's audio language
        // (Settings → Player), when they have it
        val audioLanguage = stream.optString("audioLanguage").ifEmpty { null }
        val subtitleLanguage = stream.optString("subtitleLanguage").ifEmpty { null }
        exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
            // (Vera: then Stremio's second-choice subtitle language)
            .setPreferredTextLanguages(*listOfNotNull(subtitleLanguage, stream.optString("subtitleLanguage2").ifEmpty { null }?.takeIf { subtitleLanguage != null }).toTypedArray())
            .setSelectUndeterminedTextLanguage(false)
            // (Vera: then Stremio's second-choice audio language)
            .apply { val audio = listOfNotNull(audioLanguage, stream.optString("audioLanguage2").ifEmpty { null }); if (audio.isNotEmpty()) setPreferredAudioLanguages(*audio.toTypedArray()) }
            .build()

        val address = MediaItem.Builder()
            .setUri(Uri.parse(url))
            .apply { detectedMimeType?.let { setMimeType(it) } }
            .build()
        if (VeraOwnText.hosts(address)) textSwitch = VeraTextSwitch(
            exo, lateSubs,
            read = { sub -> host.readSubtitles(SubtitleFile(VeraSubtitles.lateId(sub), sub.url, sub.lang.ifEmpty { null }, sub.label.ifEmpty { null }), toShow = true) },
            background = subtitleReader,
            main = { task -> runOnUiThread { if (!closed && !isFinishing && !isDestroyed) task.run() } },
            // (any message does: Media3 draws after each)
            drawNow = { exo.createMessage { _, _ -> }.send() },
            // (one the player picked by itself: another may do)
            failed = { sub ->
                // (another copy's: always the viewer's own pick, and the menu says so too)
                val say = if (extras?.isBorrowedSubtitle(sub.url) == true) extras?.borrowedSubtitleFailed(sub.url) == true else !controls.lateSubtitleFailed(sub)
                if (say) host.flash("Couldn't load subtitles", 2500)
            },
        )
        val subtitles = mutableListOf<MediaItem.SubtitleConfiguration>()
        val files = mutableListOf<LateSubtitle>()
        stream.optJSONArray("subtitles")?.let { list ->
            for (i in 0 until list.length()) {
                val s = list.optJSONObject(i) ?: continue
                val subUrl = s.optString("url").takeIf { it.isNotEmpty() } ?: continue
                if (textSwitch != null) {
                    val lang = s.optString("lang")
                    files += LateSubtitle(subUrl, lang, s.optString("label").ifEmpty { lang }, s.optString("source", "addon"), start = s.optBoolean("start"))
                } else subtitles += MediaItem.SubtitleConfiguration.Builder(Uri.parse(subUrl))
                    .setId(extras?.subtitleId(s.optString("source", "addon"), i))
                    .setMimeType(VeraSubtitleClean.subtitleMime(subUrl))
                    .setLanguage(s.optString("lang").ifEmpty { null })
                    .setLabel(s.optString("label").ifEmpty { s.optString("lang") })
                    .setSelectionFlags(if (s.optBoolean("start")) C.SELECTION_FLAG_DEFAULT else 0)
                    .build()
            }
        }
        currentSubtitles = subtitles.toList()
        initialAutoTextPending = subtitles.any { it.selectionFlags and C.SELECTION_FLAG_DEFAULT != 0 }
        if (files.isNotEmpty()) {
            // (PlayerTrackController turns the one to start with on, once it knows the video's own)
            lateSubtitles = files.distinctBy { it.url }
            controls.lateSubtitlesUpdated(lateSubtitles)
        }

        exo.setMediaItem(address.buildUpon().setSubtitleConfigurations(subtitles).build(), startMs.coerceAtLeast(0L))
        exo.addListener(object : Player.Listener {
            override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
                if (playWhenReady) partyPausedAt = 0L
                keepScreen()
            }

            override fun onEvents(player: Player, events: Player.Events) {
                ownText.playing = player.playWhenReady && player.playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_NONE
            }

            // (as soon as the length is known: a clip that still loads could be closed at its end, which counts as watched)
            override fun onTimelineChanged(timeline: Timeline, reason: Int) {
                val clip = (if (closed) null else extras?.standIn(exo.duration)) ?: return
                exo.stop()
                veraPlayerFailed(PlaybackException(clip.message, clip, PlaybackException.ERROR_CODE_IO_UNSPECIFIED))
            }

            override fun onPlaybackStateChanged(state: Int) {
                keepScreen()
                if (state == Player.STATE_READY) pushValidSkips(exo.duration)
                if (state == Player.STATE_ENDED) {
                    // Guests keep the player open until the host changes the episode or they leave.
                    if (guestInParty) report()
                    else finishWith(ended = true, next = upNextSeconds > 0 && !upNextDismissed)
                }
            }

            // Vera (REV 128/141): a seek tells the page where it is now (live ActionPlayer::Seek + Play Next's trigger),
            // once the seeking settles
            override fun onPositionDiscontinuity(oldPosition: Player.PositionInfo, newPosition: Player.PositionInfo, reason: Int) {
                if (reason == Player.DISCONTINUITY_REASON_SEEK || reason == Player.DISCONTINUITY_REASON_SEEK_ADJUSTMENT) {
                    controls.tracks.replayPosition(newPosition.positionMs)
                }
                if (reason != Player.DISCONTINUITY_REASON_SEEK) return
                pendingSeekReport = true
                handler.removeCallbacks(reportAfterSeek)
                handler.postDelayed(reportAfterSeek, 400)
            }

            // A subtitle of Media3's own switched on mid-line only shows from its next line: a seek to where we are
            // brings the current one up straight away (Vera's own start with that one: no seek for them, ever)
            override fun onTracksChanged(tracks: Tracks) {
                if (!unsupportedVideoReported && !exo.trackSelectionParameters.disabledTrackTypes.contains(C.TRACK_TYPE_VIDEO)) {
                    val videoGroups = tracks.groups.filter { g ->
                        g.type == C.TRACK_TYPE_VIDEO && (0 until g.length).any { i ->
                            g.getTrackFormat(i).sampleMimeType?.let { it.startsWith("video/") && it != "video/mjpeg" } == true
                        }
                    }
                    val hasUsableVideo = videoGroups.any { g ->
                        g.isSelected || (0 until g.length).any { i ->
                            val s = g.getTrackSupport(i)
                            s == C.FORMAT_HANDLED || s == C.FORMAT_EXCEEDS_CAPABILITIES
                        }
                    }
                    if (videoGroups.isNotEmpty() && !hasUsableVideo) {
                        unsupportedVideoReported = true
                        unsupportedVideoMime = videoGroups.firstNotNullOfOrNull { g ->
                            (0 until g.length).firstNotNullOfOrNull { i ->
                                g.getTrackFormat(i).sampleMimeType?.takeIf { it.startsWith("video/") && it != "video/mjpeg" }
                            }
                        }
                        exo.stop()
                        veraPlayerFailed(
                            PlaybackException(
                                "Unsupported video track: ${unsupportedVideoMime ?: "unknown"}",
                                null,
                                PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED,
                            ),
                        )
                        return
                    }
                }
                val targetId = pendingSelectSubId
                if (targetId != null) {
                    for (g in tracks.groups) {
                        if (g.type != C.TRACK_TYPE_TEXT) continue
                        val idx = (0 until g.length).firstOrNull {
                            val fid = g.getTrackFormat(it).id
                            (fid == targetId || fid?.endsWith(":$targetId") == true) && g.isTrackSupported(it)
                        }
                        if (idx != null) {
                            pendingSelectSubId = null
                            // (one that shows already brings no second change, so nothing to skip)
                            skipNextTextSeek = !g.isTrackSelected(idx)
                            if (!skipNextTextSeek) lastText = listOf(g.getTrackFormat(idx).id)
                            exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                                .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                                .setOverrideForType(TrackSelectionOverride(g.mediaTrackGroup, idx))
                                .build()
                            return
                        }
                    }
                }
                val text = tracks.groups.filter { it.type == C.TRACK_TYPE_TEXT }.flatMap { g -> (0 until g.length).filter { g.isTrackSelected(it) }.map { i -> g.getTrackFormat(i).id } }
                if (textSwitch != null) {
                    // (Vera's tracks draw in place)
                } else if (text.isNotEmpty() && text != lastText) {
                    if (skipNextTextSeek) skipNextTextSeek = false
                    else if (initialAutoTextPending || !veraRendered) initialAutoTextPending = false
                    // A replay on HLS/DASH selects the track before the jump, which already seeks.
                    else if (!controls.tracks.replayingSubtitles) exo.seekTo(exo.currentPosition)
                } else if (skipNextTextSeek && text.isNotEmpty()) {
                    skipNextTextSeek = false
                }
                lastText = text
            }

            override fun onRenderedFirstFrame() {
                // Vera: a retry that shows a picture has played; kept now, not only when the page hears the close
                if (!veraRendered) com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting.played(startingToken)
                if (!veraRendered && stream.optBoolean("veraLogRetry")) VeraCrashLog.record(this@PlayerActivity, "player", "played", null, null,
                    stream.optString("veraRelease").ifEmpty { null }, if (stream.optString("offline").isNotEmpty()) "local" else if (torrent) "torrent" else "http", stream.optString("veraLogAttempt").ifEmpty { null },
                    title = stream.optString("veraLogTitle").ifEmpty { null }, startedUnder = stream.optString("veraLogAccount"))
                veraRendered = true
                if (::controls.isInitialized) controls.onFirstFrameRendered()
            }

            override fun onPlayerError(error: PlaybackException) {
                // Vera (REV 88, phone): a stream whose connection was lost tries once more, or waits for a network,
                // before closing as below
                if (extras?.failed(error) { veraPlayerFailed(it) } == true) return
                veraPlayerFailed(error)
            }

            fun veraPlayerFailed(failure: PlaybackException) {
                // (a notice clip comes as a failed load: told as what it is, a server that sent something else)
                val clip = com.notdxbi.dxbi.tv.playback.VeraStandIn.of(failure)
                val error = if (clip == null) failure else PlaybackException(clip.message, clip, PlaybackException.ERROR_CODE_IO_INVALID_HTTP_CONTENT_TYPE)
                veraLogCode = error.errorCode
                // Vera: kept on the phone at once (the offer may stay open, or no page may be there for a download)
                VeraCrashLog.record(this@PlayerActivity, "player", "failed", null, error.errorCode,
                    stream.optString("veraRelease").ifEmpty { null }, if (stream.optString("offline").isNotEmpty()) "local" else if (torrent) "torrent" else "http", stream.optString("veraLogAttempt").ifEmpty { null },
                    // (REV 67: which title, and where in it)
                    title = stream.optString("veraLogTitle").ifEmpty { null }, position = (exo.currentPosition / 1000).toInt(),
                    length = exo.duration.takeIf { it > 0 }?.let { (it / 1000).toInt() }, startedUnder = stream.optString("veraLogAccount"),
                    // (REV 88: how it went before, when it had trouble)
                    stats = extras?.failureStats())
                // Vera: from here the position isn't where the viewer got to (its close says what to keep)
                handler.removeCallbacks(reportProgress)
                lastError = (if (torrent) TorrentEngine.failed() else null) ?: clip?.why?.words ?: describe(error)
                // A phone: a format this player can't handle may play in another app. Handed on, it
                // closes without an error (the page would otherwise move on to another stream)
                val retryCode = if (clip == null && extras?.bandwidthFailed() == true && veraBlamesConnection(error.errorCode) && hasVeraSpare(stream) &&
                    !veraServerSaidNo(stream, error.errorCode, error.cause, veraOnline())) "ERROR_CODE_IO_VERA_BANDWIDTH"
                    else error.errorCodeName.takeIf { error.errorCode in VERA_TRY_NEXT || veraServerGone(stream, error.errorCode, error.cause, veraOnline()) }
                // Give Vera's untried streams the first chance before stopping for a choice.
                if (!torrent && cantHandle(error) && !hasVeraSpare(stream) &&
                    Phone.offerOtherApp(this@PlayerActivity, stream, lastError ?: "") { elsewhere ->
                        // The failed player must not report its position as new progress.
                        if (elsewhere) finishWith(positionMs = 0L.takeIf { veraPlaybackId.isNotEmpty() })
                        else finishWith(error = lastError, veraFailed = retryCode)
                    }) return
                // (where a clip stands says nothing of the film: the next stream starts where the film was, or was to start)
                finishWith(error = lastError, veraFailed = retryCode, positionMs = if (clip == null) null else (extras?.filmPlaceMs ?: startMs).coerceAtLeast(0L), notice = clip != null)
            }

            override fun onVideoSizeChanged(videoSize: VideoSize) {
                extras?.changed()
                signStage?.video(videoSize.width, videoSize.height)
            }
            override fun onIsPlayingChanged(isPlaying: Boolean) {
                // Vera: a retry with no picture (audio only) has played once it plays (round 6 review)
                if (isPlaying && !veraRendered && exo.videoFormat == null && exo.currentTracks.groups.none { it.type == C.TRACK_TYPE_VIDEO } && stream.optBoolean("veraLogRetry")) onRenderedFirstFrame()
                if (PlaybackBus.player === this@PlayerActivity) PlaybackBus.playing(isPlaying)
                extras?.changed()
                playing = isPlaying
                subtitleLayer?.moved()
            }
        })
        if (PlaybackBus.takeQueuedClose(veraPlaybackId)) {
            finishWith(positionMs = stream.optLong("startMs", 0L).coerceAtLeast(0L))
            return
        }
        PlaybackBus.drainControls(veraPlaybackId).forEach {
            control(it)
            if (closed) return
        }
        notifyFirstDraw()
        exo.prepare()
        exo.playWhenReady = !pausedWhileProbing
        extras?.prepared()
        // (Vera, REV 128: the watch party's sync starts with the player, not with the page's next "party")
        if (party) {
            handler.removeCallbacks(partyTick)
            handler.post(partyTick)
        }
        handler.postDelayed(reportProgress, PROGRESS_INTERVAL_MS)
        if (showClock) handler.post(updateClock)
        handler.postDelayed(checkSkip, 500)
        if (torrent) handler.post(torrentStatus)
    }

    /**
     * With the controls hidden, the remote works like this: left/right skip 10 seconds, OK
     * pauses or plays. With the controls showing, the arrows move between them as usual.
     */
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val exo = player ?: return super.dispatchKeyEvent(event)
        if (event.action == KeyEvent.ACTION_DOWN) {
            when (event.keyCode) {
                KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_SPACE -> {
                    val pausing = exo.playWhenReady
                    exo.playWhenReady = !pausing
                    if (pausing && !controls.visible) controls.showForSeek() else controls.show()
                    return true
                }
                KeyEvent.KEYCODE_MEDIA_PLAY -> { exo.play(); return true }
                KeyEvent.KEYCODE_MEDIA_PAUSE -> {
                    exo.pause()
                    if (!controls.visible) controls.showForSeek() else controls.show()
                    return true
                }
                KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> { seek(+1); return true }
                KeyEvent.KEYCODE_MEDIA_REWIND -> { seek(-1); return true }
            }
            // OK presses Skip while it's up (and the controls aren't)
            if (showing != null && !controls.visible && (event.keyCode == KeyEvent.KEYCODE_DPAD_CENTER || event.keyCode == KeyEvent.KEYCODE_ENTER)) {
                doSkip()
                return true
            }
            if (controls.panelKey(event.keyCode)) return true
            if (controls.visible) controls.poke()
            // The up next card's buttons take the remote
            if (upNextShowing && !controls.visible && !controls.panelOpen) return super.dispatchKeyEvent(event)
            if (!controls.visible) {
                when (event.keyCode) {
                    KeyEvent.KEYCODE_DPAD_LEFT -> { seek(-1); return true }
                    KeyEvent.KEYCODE_DPAD_RIGHT -> { seek(+1); return true }
                    KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> {
                        val pausing = exo.playWhenReady
                        exo.playWhenReady = !pausing
                        if (pausing) controls.showForSeek() else controls.show()
                        return true
                    }
                    KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN -> { controls.show(); return true }
                }
            }
        }
        return super.dispatchKeyEvent(event)
    }

    private fun segmentEnd(s: Segment, durationMs: Long): Long =
        if (s.end < 0) durationMs else (s.end * 1000).toLong()

    private fun validSegments(durationMs: Long): List<Segment> =
        veraValidSegments(segments, durationMs)

    private fun pushValidSkips(durationMs: Long) {
        if (durationMs <= 0L || durationMs == C.TIME_UNSET || !::controls.isInitialized) return
        if (chapters.isNotEmpty() && appliedChapterDuration != durationMs) {
            appliedChapterDuration = durationMs
            val derived = VeraChapters.toSegments(chapters, durationMs)
            if (derived.isNotEmpty()) veraMergeSkips(segments, veraSkipSources, derived, VeraSkipSource.CHAPTERS)?.let { (merged, types) ->
                segments = merged
                for (t in types) veraSkipSources[t] = VeraSkipSource.CHAPTERS
            }
        }
        val uiChapters = VeraChapters.forUi(chapters, durationMs)
        if (uiChapters != lastPushedChapters) {
            lastPushedChapters = uiChapters
            controls.chaptersUpdated(uiChapters, durationMs)
        }
        val valid = validSegments(durationMs)
        if (valid != lastPushedSkips) {
            lastPushedSkips = valid
            controls.skipsUpdated(valid)
        }
    }

    private fun onChapters(found: List<VeraChapter>) {
        chapters = found
        appliedChapterDuration = -1L
        val dur = player?.duration ?: C.TIME_UNSET
        if (dur != C.TIME_UNSET && dur > 0L) pushValidSkips(dur)
    }

    private fun clearChapters() {
        veraExtractorsRef?.resetChapters()
        chapters = emptyList()
        lastPushedChapters = null
        appliedChapterDuration = -1L
        val chTypes = veraSkipSources.filterValues { it == VeraSkipSource.CHAPTERS }.keys.toSet()
        if (chTypes.isNotEmpty()) {
            segments = segments.filter { it.type !in chTypes }
            chTypes.forEach { veraSkipSources.remove(it) }
        }
        lastPushedSkips = null
        if (::controls.isInitialized) {
            controls.chaptersUpdated(emptyList(), 0L)
            val dur = player?.duration ?: C.TIME_UNSET
            if (dur != C.TIME_UNSET && dur > 0L) pushValidSkips(dur) else controls.skipsUpdated(emptyList())
        }
    }

    /** Credits confirmed by Stremio or primary sources (chapter-only Credits never drive Up Next or watched-on-close). */
    private fun creditsForUpNext(durationMs: Long): Double = veraCreditsStart(segments, veraSkipSources, durationMs)

    private fun isOpenEndedCredits(s: Segment, durationMs: Long): Boolean =
        s.type == "credits" && (s.end < 0 || segmentEnd(s, durationMs) >= durationMs - 3000)

    // Vera: in the small window there's no Skip and no Up next card (nothing there can be tapped)
    private val inPip: Boolean get() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInPictureInPictureMode

    private fun updateSkip() {
        if (inPip) return
        val exo = player ?: return
        val duration = exo.duration.takeIf { it != C.TIME_UNSET && it > 0L } ?: return
        val now = exo.currentPosition
        val valid = validSegments(duration)
        pushValidSkips(duration)
        val creditsMs = valid.filter { it.type == "credits" }.minByOrNull { it.start }?.let { (it.start * 1000).toLong() }
        if (creditsMs != null && now < creditsMs - 5_000L) creditsArmed = true
        // (not the last second of a part: pressing then would skip nothing)
        // (the up next card takes over from Skip credits; guests never get an open-ended credits pill)
        val inside = if (upNextShowing) null else valid.firstOrNull {
            now >= (it.start * 1000).toLong() &&
                !VeraSeekMode.partOver(now, segmentEnd(it, duration), skipped = it in skippedParts) &&
                !(guestInParty && isOpenEndedCredits(it, duration)) &&
                !(it.type == "credits" && upNextSeconds > 0 && upNextDismissed)
        }
        val auto = !guestInParty && inside != null &&
            veraAutoSkips(autoSkip, inside.type, veraSkipSources[inside.type], isOpenEndedCredits(inside, duration), creditsArmed)
        if (inside != null && auto && inside !in autoSkipped) {
            autoSkipped += inside
            doSkip(inside, manual = false)
            return
        }
        // (the button: credits only with Skip credits button on, REV 140, even when skipping them automatically waits)
        val seg = inside?.takeIf { it.type != "credits" || skipCredits }
        if (seg == showing) return
        showing = seg
        if (::controls.isInitialized && controls.drawsOverlays) {
            skipButton.visibility = View.GONE
            val runsToEnd = seg != null && isOpenEndedCredits(seg, duration)
            controls.skipState(seg, runsToEnd) { doSkip(seg, manual = true) }
            return
        }
        if (seg == null) {
            skipButton.visibility = View.GONE
            return
        }
        skipButton.text = when (seg.type) {
            "intro" -> "Skip intro"
            "recap" -> "Skip recap"
            else -> "Skip credits"
        }
        skipButton.visibility = View.VISIBLE
        if (!controls.visible) skipButton.requestFocus()
    }

    private fun updateUpNext() {
        if (inPip) return
        if (guestInParty) {
            upNextDismissed = false
            upNextOpenedAt = C.TIME_UNSET
            hideUpNext()
            return
        }
        val exo = player ?: return
        // Vera (REV 129): shorts from 30 s up get the card too (a 7 min Bluey, an 11 min cartoon)
        if (upNextSeconds <= 0 || exo.duration == C.TIME_UNSET || exo.duration < 30_000) return
        val duration = exo.duration
        val credits = creditsForUpNext(duration).takeIf { it > 0.0 }?.let { (it * 1000).toLong() }
        // Vera: 10 s into the credits (with time for the countdown before the end), else the
        // Next episode card setting (Off: no card; the next episode still starts at the end).
        // REV 131: continuous fallback window smoothly scaling from countdown on shorts up to veraCardMs.
        val speed = exo.playbackParameters.speed.takeIf { it > 0f } ?: 1f
        val at = if (credits != null) minOf(credits + 10_000, maxOf(credits, duration - (upNextSeconds + 2) * 1000L))
            else if (veraCardMs > 0) {
                val win = veraUpNextCardWindowMs(duration, veraCardMs, (upNextSeconds * 1000.0 * speed).toLong())
                if (win <= 0L) return
                duration - win
            } else return
        val hideAt = if (upNextOpenedAt != C.TIME_UNSET) minOf(at, upNextOpenedAt) else at
        if (exo.currentPosition < hideAt - 2000) {
            upNextDismissed = false
            upNextOpenedAt = C.TIME_UNSET
            hideUpNext()
        } else if (exo.currentPosition >= at && !upNextDismissed && !upNextShowing) {
            showUpNext()
        }
    }

    private fun showUpNext() {
        if (controls.visible) controls.hide()
        showing = null
        skipButton.visibility = View.GONE
        if (::controls.isInitialized && controls.drawsOverlays) controls.skipState(null, false) {}
        upNextShowing = true
        upNextOpenedAt = player?.currentPosition ?: C.TIME_UNSET
        // Vera (REV 129): the countdown never runs past the episode's end (at its playing speed), so the ring
        // empties as it ends instead of being cut off part full on a short one
        val exo = player
        val duration = exo?.duration ?: C.TIME_UNSET
        val pos = exo?.currentPosition ?: 0L
        val speed = exo?.playbackParameters?.speed?.takeIf { it > 0f } ?: 1f
        val playableSec = if (duration != C.TIME_UNSET && duration > 0 && pos < duration)
            kotlin.math.floor((duration - pos) / 1000.0 / speed).toInt().coerceAtLeast(1) else upNextSeconds
        upNextTotal = minOf(upNextSeconds, playableSec).coerceAtLeast(1)
        upNextLeft = upNextTotal
        handler.removeCallbacks(upNextCount)
        if (::controls.isInitialized && controls.drawsOverlays) {
            upNextCard.visibility = View.GONE
            controls.upNextState(true, nextTitle, nextArt, upNextLeft, upNextTotal, { finishWith(ended = true, next = true) }) {
                upNextDismissed = true
                hideUpNext()
            }
            handler.postDelayed(upNextCount, 1000)
            return
        }
        findViewById<TextView>(R.id.up_next_title).text = nextTitle
        findViewById<TextView>(R.id.up_next_count).text = upNextLeft.toString()
        upNextCard.visibility = View.VISIBLE
        findViewById<View>(R.id.up_next_play).requestFocus()
        handler.postDelayed(upNextCount, 1000)
        val artView = findViewById<ImageView>(R.id.up_next_art)
        if (nextArt.isEmpty() || !nextArt.startsWith("https://")) {
            loadedNextArtUrl = ""
            loadingNextArtUrl = ""
            artView.setImageDrawable(null)
        } else if (nextArt != loadedNextArtUrl && nextArt != loadingNextArtUrl) {
            val artUrl = nextArt
            loadingNextArtUrl = artUrl
            if (loadedNextArtUrl.isNotEmpty()) {
                loadedNextArtUrl = ""
                artView.setImageDrawable(null)
            }
            kotlin.concurrent.thread(name = "dxbi-up-next-art") {
                val art = runCatching {
                    val req = okhttp3.Request.Builder().url(artUrl).build()
                    VeraHttp.client.newCall(req).execute().use { r ->
                        if (r.isSuccessful) r.body?.byteStream()?.use { BitmapFactory.decodeStream(it) } else null
                    }
                }.getOrNull()
                if (!isFinishing && !isDestroyed) runOnUiThread {
                    if (loadingNextArtUrl == artUrl) loadingNextArtUrl = ""
                    if (art != null && !isFinishing && !isDestroyed && nextArt == artUrl) {
                        loadedNextArtUrl = artUrl
                        findViewById<ImageView>(R.id.up_next_art).setImageBitmap(art)
                    }
                }
            }
        }
    }

    private fun hideUpNext() {
        if (!upNextShowing && upNextCard.visibility != View.VISIBLE) return
        upNextShowing = false
        upNextCard.visibility = View.GONE
        handler.removeCallbacks(upNextCount)
        if (::controls.isInitialized && controls.drawsOverlays) {
            controls.upNextState(false, "", "", 0, 0, {}, {})
            return
        }
        playerView.requestFocus()
    }

    /** Moves the subtitles by [byMs] and returns where they are now */
    private fun shiftSubtitles(byMs: Long): Long {
        if (byMs != 0L) {
            subtitleDelayMs += byMs
            subtitleLayer?.moved()
            textSwitch?.shifted()
            // lines Media3 has passed only come back from a seek; once, after the last press
            handler.removeCallbacks(refreshSubtitles)
            if (subtitleLead == null && texts.any { it.needsSeek }) handler.postDelayed(refreshSubtitles, 600)
        }
        return subtitlesLateMs(player?.currentPosition ?: 0)
    }

    fun refit() = fitControls()

    private fun fitControls() {
        val config = resources.configuration
        controls.fit(config.screenWidthDp, config.orientation == Configuration.ORIENTATION_PORTRAIT)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if (::controls.isInitialized) fitControls()
    }

    private fun doSkip(seg: Segment? = showing, manual: Boolean = true) {
        val exo = player ?: return
        val s = seg ?: return
        val duration = exo.duration.takeIf { it != C.TIME_UNSET } ?: return
        val target = segmentEnd(s, duration).coerceAtMost(duration)
        showing = null
        skipButton.visibility = View.GONE
        if (::controls.isInitialized && controls.drawsOverlays) controls.skipState(null, false) {}
        if (isOpenEndedCredits(s, duration)) {
            if (guestInParty) return
            val goNext = if (manual) hasNext else (upNextSeconds > 0 && !upNextDismissed)
            finishWith(ended = true, next = goNext)
            return
        }
        skippedParts += s
        exo.veraJump(target, VeraSeekMode.PART_MS)
        playerView.requestFocus()
    }

    private fun seek(direction: Int) {
        val exo = player ?: return
        exo.veraStep(direction) { fromMs, toMs ->
            val tracks = controls.tracks
            if (direction < 0) {
                val switch = textSwitch
                tracks.replayJump(
                    fromMs, toMs,
                    // (a live stream's places move along with it: it would never be past this one)
                    enabled = !exo.isCurrentMediaItemDynamic && !exo.isCurrentMediaItemLive && VeraGestures.on(this, VeraGestures.REPLAY_SUBS.key),
                    selectionPending = switch?.loading == true ||
                        exo.trackSelectionParameters.overrides.values.any { it.type == C.TRACK_TYPE_TEXT },
                    canShowAttached = { choice ->
                        val raw = exo.currentTracks.groups[choice.groupIndex].getTrackFormat(choice.trackIndex).id
                        switch == null || keptText?.invoke(choice.id) == true || lateSubs.subtitleIn(raw) != null || VeraStandbySlots.isBorrowTextSlot(raw)
                    },
                    showLate = switch?.let { available ->
                        { sub, ticket ->
                            // Cached files also check the position, so ask after the jump is applied.
                            handler.post { available.show(sub) { tracks.canShowReplay(ticket, exo.currentPosition) } }
                            Unit
                        }
                    },
                    hasLate = { extras?.isBorrowedSubtitle(it.url) != true || extras?.isBorrowedSubtitleLoaded(it.url) == true },
                )
            } else {
                tracks.replayPosition(toMs)
            }
        }
        if (inPip) return
        seekFlash.text = if (direction > 0) "+10 s   ${clock(exo.currentPosition)}" else "−10 s   ${clock(exo.currentPosition)}"
        seekFlash.visibility = View.VISIBLE
        handler.removeCallbacks(hideFlash)
        handler.postDelayed(hideFlash, 900)
    }

    private var pendingSeekReport = false

    private fun report(seek: Boolean = false) {
        val exo = player ?: return
        val isSeek = seek || pendingSeekReport
        if (isSeek) {
            pendingSeekReport = false
            handler.removeCallbacks(reportAfterSeek)
        }
        val duration = exo.duration.takeIf { it != C.TIME_UNSET } ?: 0L
        // (Vera, REV 128: where the credits start, seconds, when they're in the second half: Play Next's earlier trigger)
        val creditsAtSec = creditsForUpNext(duration)
        if (extras?.keep(exo.currentPosition, duration, ended = false) != true) PlaybackBus.listener?.onProgress(exo.currentPosition, duration, !exo.isPlaying, veraPlaybackId, creditsAtSec, isSeek)
    }

    private val reportAfterSeek = Runnable { report(seek = true) }

    /** Closes the player and says how it went ([positionMs]/[durationMs]: where another app left it, instead of this one) */
    private lateinit var veraStreamJson: JSONObject
    private val veraPlaybackId by lazy {
        (if (::veraStreamJson.isInitialized) veraStreamJson else JSONObject(intent.getStringExtra(EXTRA_STREAM) ?: "{}")).optString("playbackId")
    }

    private var veraRendered = false
    private var veraLogCode: Int? = null
    private val incomingHandoffToken by lazy { intent.getIntExtra(EXTRA_HANDOFF_TOKEN, 0) }
    private val startingToken by lazy { intent.getIntExtra(EXTRA_STARTING_TOKEN, 0) }
    private data class NextLaunch(val token: Int, val json: String, val playbackId: String, var started: Boolean = false)
    private var awaitingNextToken = 0
    private var awaitingTransitionLabel = ""
    private var nextLaunch: NextLaunch? = null
    private var replacedPlayer: PlayerActivity? = null
    private var watchingFirstDraw = false
    private var staleHandoff = false
    private var firstDrawReported = false
    private var removeFirstDrawObserver: (() -> Unit)? = null

    private val transitionHost = object : TransitionHost {
        override fun launchNext(token: Int, json: String) {
            awaitingNextToken = 0
            nextLaunch = NextLaunch(token, json, JSONObject(json).optString("playbackId"))
            launchNextWhenVisible()
        }

        override fun dismissTransition(seamless: Boolean) {
            awaitingNextToken = 0
            awaitingTransitionLabel = ""
            nextLaunch = null
            if (!isFinishing && !isDestroyed) finishSeamless(seamless)
        }
    }

    private fun launchNextWhenVisible() {
        val launch = nextLaunch ?: return
        if (launch.started) return
        if (isFinishing || isDestroyed || !PlaybackBus.ownsPlayback(launch.playbackId)) {
            cancelAwaitingNext()
            return
        }
        // Start the defer deadline once, even if resume and focus callbacks both run.
        val splitScreen = Build.VERSION.SDK_INT >= 24 && isInMultiWindowMode
        if (!lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) || (!hasWindowFocus() && !splitScreen)) {
            PlaybackBus.onHandoffDeferred(launch.token)
            return
        }
        val playToken = PlaybackBus.playToken(launch.json)
        if (PlaybackBus.takeQueuedClose(launch.playbackId) || PlaybackBus.isCoverCancelled(playToken)) {
            cancelAwaitingNext()
            return
        }
        launch.started = start(this, launch.json, seamless = true, handoffToken = launch.token, startingToken = playToken)
        if (!launch.started) {
            if (!PlaybackBus.fallbackLaunch(launch.token, launch.json)) cancelAwaitingNext()
            return
        }
        PlaybackBus.onHandoffLaunchStarted(launch.token)
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) {
            watchFirstDrawTimeout()
            launchNextWhenVisible()
        }
    }

    private fun finishSeamless(seamless: Boolean) {
        if (seamless && Build.VERSION.SDK_INT >= 34) {
            overrideActivityTransition(OVERRIDE_TRANSITION_CLOSE, 0, 0)
        }
        finish()
        if (seamless && Build.VERSION.SDK_INT < 34) {
            @Suppress("DEPRECATION")
            overridePendingTransition(0, 0)
        }
    }

    private fun cancelAwaitingNext() {
        val tok = awaitingNextToken
        val launch = nextLaunch
        awaitingNextToken = 0
        awaitingTransitionLabel = ""
        nextLaunch = null
        com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting.dropCarried()
        if (tok > 0) PlaybackBus.cancelTransition(tok)
        if (launch != null) PlaybackBus.cancelHandoff(launch.token)
        if (!isFinishing && !isDestroyed) finish()
    }

    private fun showTransitionOverlay(label: String) {
        // A cover is not a video: Home must not auto-shrink it into a black small window, where the next player
        // would wait (launchNextWhenVisible) until the viewer opened the window back up.
        if (BuildConfig.PHONE_UI && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            runCatching { setPictureInPictureParams(android.app.PictureInPictureParams.Builder().setAutoEnterEnabled(false).build()) }
        }
        playerView.setOnTouchListener(null)
        if (::skipButton.isInitialized) skipButton.visibility = View.GONE
        if (::upNextCard.isInitialized) upNextCard.visibility = View.GONE
        if (::seekFlash.isInitialized) seekFlash.visibility = View.GONE
        findViewById<View>(R.id.clock)?.visibility = View.GONE
        findViewById<View>(R.id.controls)?.visibility = View.GONE
        // Phone uses Compose VeraCinemaArc scrim right over the frozen last frame kept by PlayerView.
        if (::controls.isInitialized && controls.showTransitionOverlay(label)) return
        playerView.visibility = View.GONE
        val content = findViewById<android.view.ViewGroup>(android.R.id.content)
        val density = resources.displayMetrics.density
        val box = android.widget.LinearLayout(this).apply {
            orientation = android.widget.LinearLayout.VERTICAL
            gravity = android.view.Gravity.CENTER
            val spinner = android.widget.ProgressBar(this@PlayerActivity).apply {
                isIndeterminate = true
                indeterminateTintList = android.content.res.ColorStateList.valueOf(Color.parseColor("#E5A93C"))
            }
            val size = (28 * density).toInt()
            addView(spinner, android.widget.LinearLayout.LayoutParams(size, size))
            if (label.isNotEmpty()) {
                val text = TextView(this@PlayerActivity).apply {
                    this.text = label
                    setTextColor(Color.parseColor("#F4F1EA"))
                    textSize = 15f
                    gravity = android.view.Gravity.CENTER
                    val hp = (28 * density).toInt()
                    setPadding(hp, (16 * density).toInt(), hp, 0)
                }
                addView(text)
            }
        }
        val cover = android.widget.FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
            isClickable = true
            isFocusable = true
            addView(
                box,
                android.widget.FrameLayout.LayoutParams(
                    android.widget.FrameLayout.LayoutParams.WRAP_CONTENT,
                    android.widget.FrameLayout.LayoutParams.WRAP_CONTENT,
                    android.view.Gravity.CENTER,
                ),
            )
        }
        content.addView(
            cover,
            android.widget.FrameLayout.LayoutParams(
                android.widget.FrameLayout.LayoutParams.MATCH_PARENT,
                android.widget.FrameLayout.LayoutParams.MATCH_PARENT,
            ),
        )
    }

    private fun notifyFirstDraw() {
        if (watchingFirstDraw || (incomingHandoffToken == 0 && startingToken == 0 && replacedPlayer == null && veraPlaybackId.isEmpty())) return
        watchingFirstDraw = true
        val decor = window.decorView
        val shown = Runnable {
            if (firstDrawReported || isFinishing || isDestroyed) return@Runnable
            firstDrawReported = true
            removeFirstDrawObserver?.invoke()
            removeFirstDrawObserver = null
            PlaybackBus.onPlayerShown(this, incomingHandoffToken, startingToken, veraPlaybackId)
            finishReplacedPlayer()
        }
        decor.doOnAttach {
            val observer = decor.viewTreeObserver
            val hardware = Build.VERSION.SDK_INT >= 29 && decor.isHardwareAccelerated
            if (hardware && Build.VERSION.SDK_INT >= 29) {
                observer.registerFrameCommitCallback(shown)
            }
            val drawListener = object : android.view.ViewTreeObserver.OnDrawListener {
                private var drawn = false
                override fun onDraw() {
                    if (drawn) return
                    drawn = true
                    decor.post {
                        if (observer.isAlive) observer.removeOnDrawListener(this)
                        // A deferred hardware frame can drop its commit callback. Give it time to arrive first.
                        if (hardware && !firstDrawReported) decor.postDelayed(shown, 750L) else shown.run()
                    }
                }
            }
            observer.addOnDrawListener(drawListener)
            removeFirstDrawObserver = {
                decor.removeCallbacks(shown)
                if (observer.isAlive) {
                    observer.removeOnDrawListener(drawListener)
                    if (hardware && Build.VERSION.SDK_INT >= 29) observer.unregisterFrameCommitCallback(shown)
                }
            }
        }
    }

    private fun canWaitForFirstDraw(): Boolean = lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) &&
        (hasWindowFocus() || isInMultiWindowMode)

    private fun watchFirstDrawTimeout() {
        if (!watchingFirstDraw || firstDrawReported || closed || !canWaitForFirstDraw()) return
        PlaybackBus.armFirstDrawTimeout(this, ::canWaitForFirstDraw) {
            if (!firstDrawReported && !closed && !isFinishing && !isDestroyed && canWaitForFirstDraw()) finishWith()
        }
    }

    private fun finishReplacedPlayer() {
        val old = replacedPlayer
        replacedPlayer = null
        if (old != null && !old.isFinishing && !old.isDestroyed) old.finishSeamless(true)
    }

    internal val isClosing: Boolean get() = closed

    internal fun playbackIdForBus(): String = veraPlaybackId

    internal fun matchesPlaybackId(pid: String): Boolean =
        pid.isEmpty() || pid == veraPlaybackId

    private fun finishWith(ended: Boolean = false, error: String? = null, next: Boolean = false, positionMs: Long? = null, durationMs: Long? = null, veraFailed: String? = null, notice: Boolean = false) {
        if (closed) return
        closed = true
        if (PlaybackBus.player === this) PlaybackBus.player = null
        PlaybackBus.pauseFirstDrawTimeout(this)
        handler.removeCallbacksAndMessages(null)
        if (::controls.isInitialized) controls.release()
        val exo = player
        val duration = if (notice) 0L else durationMs?.takeIf { it > 0 } ?: exo?.duration?.takeIf { it != C.TIME_UNSET } ?: 0L
        val posNow = positionMs ?: exo?.currentPosition ?: 0L
        // (Vera: where this player's credits start, its own skip times', told with the close: closed past them is
        // finished, marked watched, but not "ended": a Quality pick in the credits still switches, and no Player Ended)
        val creditsAt = if (error != null || duration <= 0L) 0.0 else creditsForUpNext(duration)
        val position = if (ended) duration else posNow
        // (Vera, REV 140: brought back to 0:00 after it played: the page tells Stremio, whose place is where it got to)
        val atZero = !ended && error == null && veraFailed == null && positionMs == null && exo != null && veraRendered && posNow <= 0L
        // (Vera, REV 141: flush any pending debounced seek synchronously before PlaybackBus.closed(...) so Core gets
        // ActionPlayer::Seek even when the viewer exits within 400 ms of seeking)
        val flushSeek = pendingSeekReport
        pendingSeekReport = false
        if (flushSeek && !ended && error == null && veraFailed == null && positionMs == null && exo != null) {
            if (extras?.keep(posNow, duration, ended = false) != true) {
                PlaybackBus.listener?.onProgress(posNow, duration, true, veraPlaybackId, creditsAt, true)
            }
        }
        // (Vera, REV 128: a watch party guest follows the host's episode instead)
        val goNext = next && !guestInParty
        val isOnline = ::veraStreamJson.isInitialized && veraStreamJson.optString("offline").isEmpty() &&
            PlaybackBus.ownsPlayback(veraPlaybackId)
        val switchLink = PlaybackBus.veraSwitch
        val switching = switchLink != null && error == null && !ended
        val switchLabel = PlaybackBus.veraSwitchLabel?.takeIf { it.isNotEmpty() }
            ?: if (switching && ::veraStreamJson.isInitialized) VeraQualities.parse(veraStreamJson).firstOrNull { it.link == switchLink }?.label.orEmpty() else ""
        val retrying = error != null && isOnline
        val goingNext = goNext && error == null && isOnline
        val transitionLabel = when {
            goingNext -> if (nextTitle.isNotEmpty()) "Starting $nextTitle…" else "Starting next episode…"
            switching && isOnline -> if (switchLabel.isNotEmpty()) "Switching to $switchLabel…" else "Switching quality…"
            retrying -> "Trying another stream…"
            else -> null
        }
        // Keep this PlayerActivity on screen as a solid-black cover across player-to-player transitions
        // (Play Next, Quality switch, automatic stream retry) so MainActivity / DetailScreen never flashes underneath.
        val canHoldInPlayer = transitionLabel != null && !inPip && PlaybackBus.listener != null && !isFinishing && !isDestroyed
        val nextToken = when {
            canHoldInPlayer -> PlaybackBus.beginTransition(
                transitionHost,
                foreground = lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED),
                label = transitionLabel!!,
            )
            // Fallback (e.g. PiP): the phone's main window supplies the cover.
            transitionLabel != null -> PlaybackBus.beginFallbackCover(transitionLabel) ?: 0
            else -> 0
        }
        if (goingNext) VeraPlayTiming.nextClosed() // (the next episode's wait starts here)
        val dispatched = finishClosed(position, duration, ended, error, goNext, veraFailed, creditsAt, nextToken, atZero)
        if (goingNext && !dispatched) VeraPlayTiming.untimed()
        if (canHoldInPlayer && dispatched) {
            if (BuildConfig.PHONE_UI) playerView.setKeepContentOnPlayerReset(true)
            if (torrent) TorrentEngine.close()
            veraLetGo()
            playerView.player = null
            player?.release()
            player = null
            signStage?.release()
            awaitingNextToken = nextToken
            awaitingTransitionLabel = transitionLabel!!
            keepScreen()
            showTransitionOverlay(awaitingTransitionLabel)
            notifyFirstDraw()
            watchFirstDrawTimeout()
            return
        }
        if (canHoldInPlayer) PlaybackBus.abortTransition(nextToken)
        else if (!dispatched && nextToken > 0) PlaybackBus.dismissCover(nextToken, snap = false)
        if (torrent) TorrentEngine.close()
        veraLetGo()
        PlaybackBus.completeHandoff(incomingHandoffToken, seamless = false)
        finishReplacedPlayer()
        PlaybackBus.dismissCover(startingToken, snap = false)
        finish()
    }

    private fun finishClosed(position: Long, duration: Long, ended: Boolean, error: String?, next: Boolean, veraFailed: String?, creditsAt: Double = 0.0, nextToken: Int = 0, atZero: Boolean = false): Boolean {
        if (veraFailed != null && !veraRendered) VeraPlayTiming.failingOver() // (REV 104: the spare stream's wait is this play's)
        if (!veraRendered && (error != null || (::controls.isInitialized && controls.isCurtainTimedOut()))) com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting.didNotPlay(startingToken) // (its ticket in the stream list)
        extras?.closing(position, duration) // Vera (REV 88)
        if (extras?.keep(position, duration, ended, creditsAt, closing = true, atZero = atZero) == true) return false
        return PlaybackBus.closed(position, duration, ended, error, next, veraPlaybackId, veraFailed, veraRendered, veraLogCode, creditsAt, nextToken, atZero, veraHeard = extras?.heard)
    }

    // Vera (REV 88, phone): a closed player lets go of its buffer at once, before the next one (Next, Quality, a spare
    // stream) fills its own; Android may keep the closed screen a while. A TV keeps it until then, as before
    private fun veraLetGo() {
        val phoneExtras = extras ?: return
        phoneExtras.release()
        extras = null
        playerView.player = null
        player?.release()
        player = null
        signStage?.release()
    }

    // Vera (phone): which process this player ran in (onCreate)
    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString("vera.run", "${android.os.Process.myPid()}:${android.os.Process.getStartUptimeMillis()}")
        outState.putBoolean("vera.closed", closed)
        outState.putBoolean("vera.elsewhere", awaitingElsewhere || extras?.elsewhere == true)
        player?.let { outState.putLong("vera.position", it.currentPosition) }
    }

    override fun onStart() {
        super.onStart()
        if (!closed) player?.let { extras?.onActivityStart(it) }
        if (awaitingNextToken > 0 || nextLaunch != null) {
            PlaybackBus.setTransitionForeground(transitionHost, true)
        }
    }

    override fun onStop() {
        if (!closed) extras?.onActivityStop()
        if (awaitingNextToken > 0 || nextLaunch != null) {
            PlaybackBus.setTransitionForeground(transitionHost, false)
        }
        super.onStop()
    }

    override fun onPostResume() {
        super.onPostResume()
        window.decorView.post {
            watchFirstDrawTimeout()
            launchNextWhenVisible()
        }
    }

    override fun onResume() {
        super.onResume()
        pausedWhileProbing = false
        if (awaitingElsewhere) {
            awaitingElsewhere = false
            leaveAfterRestart()
        }
    }

    override fun onPause() {
        super.onPause()
        PlaybackBus.pauseFirstDrawTimeout(this)
        // Leaving the app (Home button) pauses, unless it carries on in the phone app's small window;
        // the progress so far is kept
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N || !isInPictureInPictureMode) {
            if (player == null) pausedWhileProbing = true
            player?.pause()
        }
        report()
    }

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        extras?.leaving()
    }

    /** The phone app's small window (dx.bi TV never opens one): just the picture in it, a little bigger subtitles */
    override fun onPictureInPictureModeChanged(inPip: Boolean, newConfig: Configuration) {
        super.onPictureInPictureModeChanged(inPip, newConfig)
        if (!::playerView.isInitialized || closed) return
        // Vera: Skip shows again (if still in a part) once the small window opens back up
        showing = null
        if (inPip) {
            if (::controls.isInitialized) {
                controls.hide()
                if (controls.drawsOverlays) controls.skipState(null, false) {}
            }
            skipButton.visibility = View.GONE
            seekFlash.visibility = View.GONE
            // (its countdown stops too: closing the small window mustn't start the next episode)
            if (::upNextCard.isInitialized) hideUpNext()
            subtitleLayer?.setTextSize(subtitleSize * 1.6f)
        } else {
            subtitleLayer?.setTextSize(subtitleSize)
            // The small window was closed (not opened back up): the video's over
            if (lifecycle.currentState == Lifecycle.State.CREATED) finishWith()
        }
    }

    /** What the phone app's part of the player can ask of it */
    private val host = object : PlayerHost {
        override val activity get() = this@PlayerActivity
        override val playerView get() = this@PlayerActivity.playerView
        override val seekFlash get() = this@PlayerActivity.seekFlash
        override fun seek(direction: Int) = this@PlayerActivity.seek(direction)
        override fun shiftSubtitles(byMs: Long) = this@PlayerActivity.shiftSubtitles(byMs)
        override fun subtitleTextSize(fraction: Float) { subtitleLayer?.setTextSize(fraction) }
        override fun leaveParty() { PlaybackBus.listener?.onPartyLeave() }
        override fun finishWith(ended: Boolean, next: Boolean, positionMs: Long?, durationMs: Long?) =
            this@PlayerActivity.finishWith(ended = ended, next = next, positionMs = positionMs, durationMs = durationMs)

        override fun flash(text: String, forMs: Long) {
            handler.removeCallbacks(hideFlash)
            if (text.isEmpty()) {
                seekFlash.visibility = View.GONE
                return
            }
            seekFlash.text = text
            seekFlash.visibility = View.VISIBLE
            handler.postDelayed(hideFlash, forMs)
        }

        override fun activeResolvedHint(uri: String): String? =
            resolvedHintUrl?.takeIf { uri == canonicalUrl }

        override fun consumeResolvedHint(uri: String): String? =
            if (uri == canonicalUrl) resolvedHintUrl.also { resolvedHintUrl = null } else null

        override fun activeExternalSubtitle(): SelectedSubtitle? {
            val (track, on) = subtitleFileOn() ?: return null
            // (the one that shows, when Vera chose another)
            val led = subtitleLead?.takeIf { it.isFor(track) }?.id
            val shows = if (led == null) on else subtitleFiles().firstOrNull { it.id == led } ?: on
            if (extras?.isBorrowedSubtitle(shows.url) == true) return null
            return SelectedSubtitle(url = shows.url, lang = shows.lang, label = shows.label)
        }

        override fun subtitleFiles(): List<SubtitleFile> =
            currentSubtitles.mapNotNull { sub -> sub.id?.let { SubtitleFile(it, sub.uri.toString(), sub.language, sub.label) } } +
                lateSubtitles
                    .filterNot { extras?.isBorrowedSubtitle(it.url) == true && extras?.isBorrowedSubtitleLoaded(it.url) != true }
                    .map { SubtitleFile(VeraSubtitles.lateId(it), it.url, it.lang.ifEmpty { null }, it.label.ifEmpty { null }) }

        // (a replay's isn't the viewer's choice: nothing syncs it, and a TV isn't handed it)
        override fun subtitleFileOn() = if (controls.tracks.replayingSubtitles) null else fileOn()

        override fun subtitleFileReplayed() = if (controls.tracks.replayingSubtitles) fileOn() else null

        private fun fileOn(): Pair<String, SubtitleFile>? {
            val exo = player ?: return null
            if (exo.trackSelectionParameters.disabledTrackTypes.contains(C.TRACK_TYPE_TEXT)) return null
            val selectedId = exo.currentTracks.groups
                .filter { it.type == C.TRACK_TYPE_TEXT && it.isSelected }
                .firstNotNullOfOrNull { g ->
                    (0 until g.length).firstOrNull { g.isTrackSelected(it) }?.let { g.getTrackFormat(it).id }
                } ?: return null
            lateSubs.subtitleIn(selectedId)?.let { sub ->
                // (a copy of the same length has the right timing already)
                if (sub.sameLength && extras?.isBorrowedSubtitle(sub.url) == true) return null
                // (by the file's own name: its slot gets other files)
                val id = VeraSubtitles.lateId(sub)
                return id to SubtitleFile(id, sub.url, sub.lang.ifEmpty { null }, sub.label.ifEmpty { null })
            }
            val sub = currentSubtitles.firstOrNull { cfg ->
                val sid = cfg.id
                sid != null && (selectedId == sid || selectedId.endsWith(":$sid"))
            } ?: return null
            return selectedId to SubtitleFile(sub.id.orEmpty(), sub.uri.toString(), sub.language, sub.label)
        }

        override fun readSubtitles(file: SubtitleFile, toShow: Boolean): VeraSubtitleFile? {
            if (extras?.isBorrowedSubtitle(file.url) == true) {
                return extras?.readBorrowedSubtitle(file.url, signStage, signLines)
            }
            val from = subtitleSource ?: return null
            VeraStreamHeaderInterceptor.recordSubtitleUrl(externalSubtitleUrls, file.url)
            return try {
                VeraSubtitleFile.read(from.createDataSource(), file.url, file.lang, VeraSubtitleClean.parserFactory(signs = true, lines = signLines.takeIf { toShow && signStage != null }))
            } catch (e: java.io.IOException) {
                // (the kind only: the message can hold the link)
                android.util.Log.w("VeraSync", "subtitles not read: ${e.javaClass.simpleName}")
                null
            }
        }

        override fun lead(lead: VeraSubtitleLead?) {
            subtitleLead = lead
            handler.removeCallbacks(refreshSubtitles)
            subtitleLayer?.moved()
        }

        override fun delaySubtitles(toMs: Long) {
            if (subtitleLead != null) {
                subtitleDelayMs = toMs
                subtitleLayer?.moved()
            } else shiftSubtitles(toMs - subtitleDelayMs)
        }

        override val subtitleDelayUs: Long get() = subtitleDelayMs * 1000L

        override fun streamNow(stream: JSONObject): JSONObject {
            val attached = currentSubtitles.map { LateSubtitle(it.uri.toString(), it.language.orEmpty(), it.label.orEmpty(), it.id?.substringBefore(':') ?: "addon") }
            // (whoever goes on looks for Stremio's own times again)
            return veraStreamNow(
                stream, attached + lateSubtitles, if (hasNext) JSONObject().put("title", nextTitle).put("thumbnail", nextArt) else null,
                segments.filter { veraSkipSources[it.type] != VeraSkipSource.STREMIO && veraSkipSources[it.type] != VeraSkipSource.CHAPTERS },
            )
        }

        override fun attachLateSubtitlesAndSelect(lang: String?, label: String?, url: String?, all: List<LateSubtitle>) {
            val u = url ?: return
            val list = if (all.isNotEmpty()) all else lateSubtitles
            val picked = list.firstOrNull { it.url == u }
                ?: LateSubtitle(u, lang.orEmpty(), label ?: lang.orEmpty())
            this@PlayerActivity.attachLateSubtitlesAndSelect(picked, list)
        }

        override fun reload(choose: (ExoPlayer) -> Unit) {
            // (the subtitles on now show again without a seek of their own; a replay's don't come back)
            if (!controls.tracks.replayingSubtitles && player?.currentTracks?.groups?.any { it.type == C.TRACK_TYPE_TEXT && it.isSelected } == true) skipNextTextSeek = true
            this@PlayerActivity.reload(currentSubtitles, choose)
        }

        override fun standbyFormat(id: String): androidx.media3.common.Format? =
            lateSubs.formatFor(id) ?: extras?.standbyFormat(id)

        override fun addLateSubtitles(more: List<LateSubtitle>) {
            // (only [textSwitch] can turn them on)
            if (textSwitch == null) return
            lateSubtitles = (lateSubtitles + more).distinctBy { it.url }
            controls.lateSubtitlesUpdated(lateSubtitles)
        }

        override fun dropBorrowedSubtitles() {
            val exo = player ?: return
            fun borrowed(sub: LateSubtitle) = extras?.isBorrowedSubtitle(sub.url) == true
            textSwitch?.cancel()
            val on = exo.trackSelectionParameters.overrides.keys.firstNotNullOfOrNull { lateSubs.subtitleIn(it.id) }
            if (on != null && borrowed(on)) {
                exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                    .clearOverridesOfType(C.TRACK_TYPE_TEXT).setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build()
            }
            lateSubs.forget(::borrowed)
            lateSubtitles = lateSubtitles.filterNot(::borrowed)
            controls.lateSubtitlesUpdated(lateSubtitles)
        }

        override fun userSubtitleAction() {
            extras?.borrowedSubtitlePicked(null)
            initialAutoTextPending = false
            pendingSelectSubId = null
            textSwitch?.cancel()
        }

        override fun borrowSignLines(): VeraSignLines? = signLines.takeIf { signStage != null }

        override fun fallbackBorrowedSubtitle(language: String?): Boolean =
            ::controls.isInitialized && controls.tracks.fallbackForLanguage(language)
    }

    private fun attachLateSubtitlesAndSelect(chosen: LateSubtitle, all: List<LateSubtitle>) {
        if (player == null) return
        val list = if (all.isNotEmpty()) all else lateSubtitles
        val candidates = (list + chosen).distinctBy { it.url }
        for (s in candidates) if (extras?.isBorrowedSubtitle(s.url) != true) VeraStreamHeaderInterceptor.recordSubtitleUrl(externalSubtitleUrls, s.url)
        val switch = textSwitch ?: return attachLateSubtitlesByReload(chosen, candidates)
        if (extras?.isBorrowedSubtitle(chosen.url) == true) extras?.borrowedSubtitlePicked(chosen.url)
        // (all of them stay to choose from)
        if (lateSubtitles.none { it.url == chosen.url }) lateSubtitles = candidates
        switch.show(chosen, byViewer = ::controls.isInitialized && controls.tracks.asksForViewer)
    }

    private fun attachLateSubtitlesByReload(chosen: LateSubtitle, candidates: List<LateSubtitle>) {
        if (player == null) return
        val merged = ArrayList(currentSubtitles)
        val existingUrls = merged.map { it.uri.toString() }.toMutableSet()
        var chosenId: String? = null
        fun idFor(s: LateSubtitle) = "${s.source}:late:${s.url.hashCode()}"
        for (s in candidates) {
            val sid = idFor(s)
            if (s.url == chosen.url) chosenId = sid
            if (!existingUrls.add(s.url)) continue
            merged += MediaItem.SubtitleConfiguration.Builder(Uri.parse(s.url))
                .setId(sid)
                .setMimeType(VeraSubtitleClean.subtitleMime(s.url))
                .setLanguage(s.lang.ifEmpty { null })
                .setLabel(s.label.ifEmpty { s.lang })
                .setSelectionFlags(if (s.url == chosen.url) C.SELECTION_FLAG_DEFAULT else 0)
                .build()
        }
        currentSubtitles = merged
        lateSubtitles = emptyList()
        if (::controls.isInitialized) controls.lateSubtitlesUpdated(emptyList())
        if (canonicalUrl.isEmpty()) return
        initialAutoTextPending = false
        skipNextTextSeek = true
        pendingSelectSubId = chosenId
        reload(merged) {}
    }

    /** The video made anew where it is */
    private fun reload(subtitles: List<MediaItem.SubtitleConfiguration>, choose: (ExoPlayer) -> Unit) {
        val exo = player ?: return
        val targetUrl = canonicalUrl.ifEmpty { return }
        if (controls.tracks.replayingSubtitles) {
            textSwitch?.cancel()
            controls.tracks.stopReplay()
        }
        val pos = exo.currentPosition
        val play = exo.playWhenReady
        val item = MediaItem.Builder()
            .setUri(Uri.parse(targetUrl))
            .apply { detectedMimeType?.let { setMimeType(it) } }
            .setSubtitleConfigurations(subtitles)
            .build()
        clearChapters()
        extras?.reloading() // (Vera: the wait that follows isn't a stall, nor a sign of a slow connection)
        exo.setMediaItem(item, pos)
        choose(exo)
        exo.prepare()
        exo.playWhenReady = play
    }

    /**
     * Media3 draws subtitles inside the picture's frame, so zooming in (or Fill, or removing black
     * bars) scaled them with the picture and pushed them off the screen. They're drawn over the
     * player instead, over the part of the picture that's on screen: under the video as before,
     * and never past the screen's edges whatever the zoom. Re-measured only when the frame moves.
     */
    private var preDrawListener: android.view.ViewTreeObserver.OnPreDrawListener? = null
    private val subLastRect = android.graphics.Rect()
    // (a jump while paused shows its frame a little later)
    @Volatile private var playing = false
    private val frameClock = VeraFrameClock { timeMs, shownNs ->
        val stage = signStage?.takeIf { !it.broken }
        if (stage != null) stage.frame(timeMs, shownNs) else if (!playing) handler.post { subtitleLayer?.moved() }
    }
    private val subtitleClock = object : VeraSubtitleLayer.Clock {
        override val nowMs get() = frameClock.at(player?.currentPosition ?: 0).let { it - subtitlesLateMs(it) }
        override val running get() = player?.isPlaying == true
        override val soonNs get() = frameClock.soon()
    }

    private val subShownRect = android.graphics.Rect()
    private val subLastWhole = android.graphics.Rect()
    private val subWholeRect = android.graphics.Rect()

    private fun subtitlesOnScreen() {
        val subs = playerView.subtitleView ?: return
        val overlay = playerView.overlayFrameLayout ?: return
        val frame = playerView.findViewById<View>(androidx.media3.ui.R.id.exo_content_frame) ?: return
        if (subs.parent !== overlay) {
            (subs.parent as? android.view.ViewGroup)?.removeView(subs)
            overlay.addView(subs, android.widget.FrameLayout.LayoutParams(0, 0))
        }
        val signs = subtitleLayer?.attach(overlay)
        preDrawListener?.let { old ->
            val vto = playerView.viewTreeObserver
            if (vto.isAlive) vto.removeOnPreDrawListener(old)
        }
        subLastRect.setEmpty()
        val l = android.view.ViewTreeObserver.OnPreDrawListener {
            subtitleLayer?.follow()
            // the frame as drawn (scaled about its centre, then moved), within the player
            val cx = frame.left + frame.width / 2f + frame.translationX
            val cy = frame.top + frame.height / 2f + frame.translationY
            val hw = frame.width * frame.scaleX / 2f
            val hh = frame.height * frame.scaleY / 2f
            subShownRect.set(
                maxOf(0, (cx - hw).toInt()), maxOf(0, (cy - hh).toInt()),
                minOf(playerView.width, (cx + hw).toInt()), minOf(playerView.height, (cy + hh).toInt()),
            )
            // (signs are on the picture itself: zoomed in, they grow with it and its edges are outside the player)
            subWholeRect.set((cx - hw).toInt(), (cy - hh).toInt(), (cx + hw).toInt(), (cy + hh).toInt())
            if (subShownRect.width() <= 0 || subShownRect.height() <= 0 || subShownRect == subLastRect && subWholeRect == subLastWhole) return@OnPreDrawListener true
            subLastRect.set(subShownRect)
            subLastWhole.set(subWholeRect)
            for ((view, rect) in listOf(subs to subShownRect, signs to subWholeRect)) view?.layoutParams = (view.layoutParams as android.widget.FrameLayout.LayoutParams).apply {
                width = rect.width()
                height = rect.height()
                leftMargin = rect.left
                topMargin = rect.top
                // (without, a phone in Arabic or Hebrew counts from the right)
                gravity = android.view.Gravity.TOP or android.view.Gravity.LEFT
            }
            false // drawn on the next frame, at the new size
        }
        preDrawListener = l
        playerView.viewTreeObserver.addOnPreDrawListener(l)
    }

    /**
     * Vera: another player opened over this one (the next episode, a spare stream): it goes without telling
     * the page. Its torrent stops, unless the new one plays a torrent too (the engine has moved on to that one)
     */
    private fun veraReplaced(nextIsTorrent: Boolean, keepWindow: Boolean = false) {
        if (closed) return
        closed = true
        if (PlaybackBus.player === this) PlaybackBus.player = null
        PlaybackBus.pauseFirstDrawTimeout(this)
        handler.removeCallbacksAndMessages(null)
        player?.pause()
        player?.let { exo -> extras?.closing(exo.currentPosition, exo.duration.takeIf { it != C.TIME_UNSET } ?: 0L) }
        if (torrent && !nextIsTorrent) TorrentEngine.close()
        veraLetGo()
        // (a TV, which veraLetGo leaves alone, lets go of its decoder now too, not when Android destroys this screen)
        if (::controls.isInitialized) controls.release()
        playerView.player = null
        player?.release()
        player = null
        signStage?.release()
        if (keepWindow && !inPip) {
            showTransitionOverlay("")
        } else {
            finishSeamless(true)
        }
    }

    /**
     * Vera (phone): the viewer sent another stream to a Chromecast or another app while this one played (in the
     * small window): it stops as for a new player, its place told to the page first
     */
    fun veraHandOver(nextIsTorrent: Boolean) {
        if (closed) return
        report()
        veraReplaced(nextIsTorrent)
    }

    internal fun reportBeforeHandoff() {
        if (!closed) report()
    }

    override fun onDestroy() {
        val recreatingPlayback = isChangingConfigurations && !closed
        PlaybackBus.pauseFirstDrawTimeout(this)
        removeFirstDrawObserver?.invoke()
        removeFirstDrawObserver = null
        finishReplacedPlayer()
        nextLaunch?.takeUnless { it.started && PlaybackBus.handoffRegistered(it.token) }?.let { cancelAwaitingNext() }
        PlaybackBus.detachTransition(transitionHost)
        if (!recreatingPlayback && !staleHandoff) {
            PlaybackBus.completeHandoff(incomingHandoffToken, seamless = false)
            if (!firstDrawReported) PlaybackBus.dismissCover(startingToken, snap = false)
        }
        preDrawListener?.let { l ->
            val vto = playerView.viewTreeObserver
            if (vto.isAlive) vto.removeOnPreDrawListener(l)
        }
        preDrawListener = null
        if (!closed && !recreatingPlayback) finishWith()
        handler.removeCallbacksAndMessages(null)
        if (PlaybackBus.player === this) PlaybackBus.player = null
        if (::controls.isInitialized) controls.release()
        if (::zoom.isInitialized) zoom.release()
        extras?.release()
        textSwitch?.cancel()
        lateSubs.clear()
        player?.release()
        player = null
        signStage?.release()
        super.onDestroy()
    }

    /**
     * Stremio's subtitle settings (size, colours, outline, position) instead of the player's white
     * text on black boxes. Colours come as #RRGGBB or #RRGGBBAA.
     */
    private fun styleSubtitles(style: JSONObject) {
        val view = playerView.subtitleView ?: return
        fun color(key: String, fallback: Int): Int {
            val hex = style.optString(key).removePrefix("#")
            val v = hex.toLongOrNull(16) ?: return fallback
            return when (hex.length) {
                6 -> (0xFF000000 or v).toInt()
                8 -> ((v and 0xFF) shl 24 or (v ushr 8)).toInt()
                else -> fallback
            }
        }
        val opacity = (style.optDouble("opacity", 100.0) / 100).coerceIn(0.0, 1.0)
        val text = color("text", Color.WHITE).let { Color.argb((Color.alpha(it) * opacity).toInt(), Color.red(it), Color.green(it), Color.blue(it)) }
        val outline = color("outline", Color.BLACK)
        // (Inter, as the rest of Vera; letters it doesn't have come from the device's fonts)
        val typeface = ResourcesCompat.getFont(this, if (style.optBoolean("bold")) R.font.inter_700 else R.font.inter_500)
            ?: if (style.optBoolean("bold")) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
        view.setStyle(CaptionStyleCompat(
            text,
            color("background", Color.TRANSPARENT),
            Color.TRANSPARENT,
            if (Color.alpha(outline) > 0) CaptionStyleCompat.EDGE_TYPE_OUTLINE else CaptionStyleCompat.EDGE_TYPE_NONE,
            outline,
            typeface,
        ))
        // the file's own colours and sizes would win over these otherwise
        view.setApplyEmbeddedStyles(false)
        view.setApplyEmbeddedFontSizes(false)
        val size = style.optDouble("size", 100.0).coerceIn(50.0, 300.0) / 100
        subtitleSize = (SubtitleView.DEFAULT_TEXT_SIZE_FRACTION * size).toFloat()
        subtitleLayer?.setTypeface(typeface)
        subtitleLayer?.setTextSize(subtitleSize)
        // Stremio's offset is how far up from the bottom of the picture the lines sit
        val offset = style.optDouble("offset", 5.0).coerceIn(0.0, 40.0) / 100
        view.setBottomPaddingFraction(0f)
        view.addOnLayoutChangeListener { v, _, top, _, bottom, _, _, _, _ ->
            val pad = ((bottom - top) * offset).toInt()
            if (v.paddingBottom != pad) v.post { v.setPadding(0, 0, 0, pad) }
        }
    }

    private fun hasVeraSpare(stream: JSONObject): Boolean = veraHasSpare(stream)

    /** The device has working internet, as Android itself checked: a network alone isn't enough */
    private fun veraOnline(): Boolean {
        val cm = getSystemService(android.net.ConnectivityManager::class.java) ?: return false
        return cm.getNetworkCapabilities(cm.activeNetwork)?.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true
    }

    /** Errors about the file itself (its format or codecs), not the connection: another player may manage */
    private fun cantHandle(error: PlaybackException): Boolean = error.errorCode in setOf(
        PlaybackException.ERROR_CODE_DECODER_INIT_FAILED,
        PlaybackException.ERROR_CODE_DECODER_QUERY_FAILED,
        PlaybackException.ERROR_CODE_DECODING_FAILED,
        PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED,
        PlaybackException.ERROR_CODE_DECODING_FORMAT_EXCEEDS_CAPABILITIES,
        PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED,
        PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED,
        PlaybackException.ERROR_CODE_PARSING_MANIFEST_UNSUPPORTED,
        PlaybackException.ERROR_CODE_AUDIO_TRACK_INIT_FAILED,
    )

    private fun describe(error: PlaybackException): String = when (error.errorCode) {
        // (the status tells the page a link that's gone or forbidden from one whose server only failed: dxbi-tv.js)
        PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS -> veraHttpStatus(error)?.let { "the server refused it (HTTP $it)" } ?: "the server refused it"
        PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
        PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT -> "the connection failed"
        PlaybackException.ERROR_CODE_DECODER_INIT_FAILED,
        PlaybackException.ERROR_CODE_DECODING_FAILED,
        PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED,
        PlaybackException.ERROR_CODE_DECODING_FORMAT_EXCEEDS_CAPABILITIES -> when (unsupportedVideoMime) {
            "video/wvc1" -> "this ${if (phone) "phone" else "TV"} can't decode its VC-1 video (Blu-ray REMUX); pick an H.264 or HEVC release"
            "video/mpeg2" -> "this ${if (phone) "phone" else "TV"} can't decode its MPEG-2 video (DVD REMUX); pick an H.264 or HEVC release"
            // Vera: sound (DTS, TrueHD) plays with the bundled FFmpeg decoder; what fails is mostly the picture
            else -> "this ${if (phone) "phone" else "TV"} can't decode its picture or sound (Dolby Vision and 4K HEVC often can't play: pick an HDR10 or 1080p release)"
        }
        PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED -> "its file format isn't supported"
        else -> error.errorCodeName.removePrefix("ERROR_CODE_").lowercase().replace('_', ' ')
    }

    private fun clock(ms: Long): String {
        val s = ms / 1000
        return if (s >= 3600) "%d:%02d:%02d".format(s / 3600, s / 60 % 60, s % 60) else "%d:%02d".format(s / 60, s % 60)
    }

    companion object {
        const val EXTRA_STREAM = "stream"
        const val EXTRA_SEAMLESS = "vera_seamless"
        private const val EXTRA_HANDOFF_TOKEN = "vera_handoff"
        private const val EXTRA_STARTING_TOKEN = "vera_starting"

        /** Phone: the way the upright/sideways button holds (PhoneControls), for the next episode's player; null: follows auto-rotate */
        internal var heldOrientation: Int? = null

        fun start(context: Context, json: String, seamless: Boolean = false, handoffToken: Int = 0, startingToken: Int = 0): Boolean {
            val intent = Intent(context, PlayerActivity::class.java)
                .putExtra(EXTRA_STREAM, json)
                .putExtra(EXTRA_SEAMLESS, seamless)
                .putExtra(EXTRA_HANDOFF_TOKEN, handoffToken)
                .putExtra(EXTRA_STARTING_TOKEN, startingToken)
            if (context !is android.app.Activity) intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            return try {
                val options = if (seamless) android.app.ActivityOptions.makeCustomAnimation(context, 0, 0).toBundle() else null
                context.startActivity(intent, options)
                true
            } catch (error: RuntimeException) {
                android.util.Log.w("dxbi", "Couldn't open the Android player (${error.javaClass.simpleName})")
                false
            }
        }
        private fun hasUntried(stream: JSONObject, list: String): Boolean {
            val candidates = stream.optJSONArray(list) ?: return false
            val tried = mutableSetOf(stream.optString("hash").substringBefore('?'))
            stream.optJSONArray("veraTried")?.let { links ->
                for (i in 0 until links.length()) tried.add(links.optString(i).substringBefore('?'))
            }
            return (0 until candidates.length()).any { i ->
                val link = candidates.optString(i)
                link.startsWith("#/player/") && link.substringBefore('?') !in tried
            }
        }

        internal fun veraHasSpare(stream: JSONObject): Boolean = hasUntried(stream, "veraNext")

        /**
         * Only this stream's server can't be reached: the device is online and the same file is on another one, which the page
         * tries next (StreamRetrySpec.lean, section 8, androidRetryCode). Not when Vera itself stopped the request (18+).
         */
        internal fun veraServerGone(stream: JSONObject, code: Int, cause: Throwable?, online: Boolean): Boolean =
            (code == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED ||
                code == PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT) &&
                online && hasUntried(stream, "veraMirrors") &&
                generateSequence(cause) { it.cause }.take(10).none { it is VeraMediaGuard.Blocked }

        /**
         * The server itself said no (its answer, or a refused connection) and the same file is on another one. A server that
         * goes away halfway leaves the player without video first, which looks like a slow line (serverSaidNo there).
         */
        internal fun veraServerSaidNo(stream: JSONObject, code: Int, cause: Throwable?, online: Boolean): Boolean = when (code) {
            PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS, PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND,
            PlaybackException.ERROR_CODE_IO_INVALID_HTTP_CONTENT_TYPE -> online && hasUntried(stream, "veraMirrors")
            else -> veraServerGone(stream, code, cause, online) &&
                generateSequence(cause) { it.cause }.take(10).any { it is java.net.ConnectException }
        }

        // A lost network connection would fail every stream in the same way.
        private val VERA_TRY_NEXT = setOf(
            PlaybackException.ERROR_CODE_DECODING_FAILED, PlaybackException.ERROR_CODE_DECODER_INIT_FAILED,
            PlaybackException.ERROR_CODE_DECODER_QUERY_FAILED, PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED,
            PlaybackException.ERROR_CODE_DECODING_FORMAT_EXCEEDS_CAPABILITIES, PlaybackException.ERROR_CODE_AUDIO_TRACK_INIT_FAILED,
            PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED, PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED,
            PlaybackException.ERROR_CODE_PARSING_MANIFEST_MALFORMED, PlaybackException.ERROR_CODE_PARSING_MANIFEST_UNSUPPORTED,
            PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS, PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND,
            PlaybackException.ERROR_CODE_IO_INVALID_HTTP_CONTENT_TYPE,
        )
        private const val PROGRESS_INTERVAL_MS = 5000L
        private const val SEEK_STEP_MS = 10_000L
        // (as many as there are at once: a server that doesn't answer mustn't hold up the next pick)
        private val subtitleReader = java.util.concurrent.Executors.newCachedThreadPool { task ->
            Thread(task, "vera-subtitle").apply { isDaemon = true }
        }
    }
}
