package com.notdxbi.dxbi.tv

import android.content.pm.ActivityInfo
import android.os.Handler
import android.os.Looper
import android.view.ViewGroup
import androidx.annotation.OptIn
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterExitState
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.dismiss
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.C
import androidx.media3.common.Player
import androidx.media3.common.Tracks
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import androidx.media3.ui.SubtitleView
import coil3.compose.AsyncImage
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.VeraHeading
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCinemaArc
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiGoodbye
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraPreVideoCurtain
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSheetHandle
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSwitch
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons
import com.notdxbi.dxbi.tv.phone.ui.shared.rememberVeraPulledSheet
import com.notdxbi.dxbi.tv.phone.ui.shared.veraCinemaRimBrush
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.shared.veraStageBeamIntensity
import com.notdxbi.dxbi.tv.phone.ui.shared.veraStepIn
import com.notdxbi.dxbi.tv.phone.ui.shared.veraStepOut
import org.json.JSONObject
import com.notdxbi.dxbi.tv.playback.BorrowTiming
import com.notdxbi.dxbi.tv.playback.BorrowTrack
import com.notdxbi.dxbi.tv.playback.BorrowedAudio
import com.notdxbi.dxbi.tv.playback.VeraChapter
import com.notdxbi.dxbi.tv.playback.SeekPreviewCard
import com.notdxbi.dxbi.tv.playback.SeekPreviewController
import com.notdxbi.dxbi.tv.playback.SeekPreviewFrame
import com.notdxbi.dxbi.tv.playback.VeraChapters
import com.notdxbi.dxbi.tv.playback.VeraSeekMode
import com.notdxbi.dxbi.tv.playback.PlayerTrackController
import com.notdxbi.dxbi.tv.playback.VeraGestures
import com.notdxbi.dxbi.tv.playback.VeraPlaySpeed
import com.notdxbi.dxbi.tv.playback.VeraPlayerPrefs
import com.notdxbi.dxbi.tv.playback.VeraQualities
import com.notdxbi.dxbi.tv.playback.VeraQuality
import com.notdxbi.dxbi.tv.playback.SubtitleChoice
import com.notdxbi.dxbi.tv.playback.SubtitleSync
import com.notdxbi.dxbi.tv.playback.SyncSays
import com.notdxbi.dxbi.tv.playback.AudioVersion
import com.notdxbi.dxbi.tv.playback.MenuLanguage
import com.notdxbi.dxbi.tv.playback.LanguageMenu
import com.notdxbi.dxbi.tv.playback.audio
import com.notdxbi.dxbi.tv.playback.VeraLanguageMenu
import com.notdxbi.dxbi.tv.playback.VeraSubtitles
import com.notdxbi.dxbi.tv.playback.createExoTrackController
import com.notdxbi.dxbi.tv.playback.veraJump

/**
 * Vera: the player's controls on a phone (vera/mobile.mjs puts this file in place of dx.bi's own).
 *  - at the top: back; the series (or film) with "S1 · E3" under it, and the episode's name when it's
 *    short; Cast, settings and the lock
 *  - in the middle: back 10 s · play · forward 10 s
 *  - at the bottom: "18:21 / 48:00 · Intro"; Next episode (one tap), a hairline, CC (subtitles on or off)
 *    and upright or sideways; the bar, split where the intro, recap and credits are
 *  - settings: one black sheet from the bottom middle (Subtitles, Audio with the sound, Speed, Quality,
 *    Picture, the watch party, Stream info, another app); each opens its choices in the same sheet
 * It turns with the phone while auto-rotate is on, never past the phone's rotation lock; the
 * upright/sideways button holds a way until the phone itself is turned that way (with the lock on, it keeps it).
 * What's chosen is remembered per profile (VeraPlayerPrefs). (TVs keep [PlayerControls].)
 */
@OptIn(UnstableApi::class)
@kotlin.OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
class PhoneControls(
    private val activity: PlayerActivity,
    private val playerView: PlayerView,
    private val exo: ExoPlayer,
    private val sound: SoundMode,
    private val zoom: PictureZoom,
    private val sync: SubtitleSync,
    private val borrowed: BorrowedAudio,
    private val subtitleTextSize: (Float) -> Unit,
    private val accent: Int,
    private val stream: JSONObject,
    hasNext: Boolean,
    private val showClock: Boolean,
    /** Follows Cast as it starts: read while drawing */
    private val canCast: () -> Boolean,
    private val seek: (Int) -> Unit,
    private val flash: (String, Long) -> Unit,
    private val leaveParty: () -> Unit,
    private val leave: (Boolean) -> Unit,
    private val onLock: () -> Unit,
    private val onUnlock: () -> Unit,
    private val onExternal: () -> Unit,
    private val onPlay: () -> Unit,
    private val onAttachLateSubtitle: (LateSubtitle, List<LateSubtitle>) -> Unit = { _, _ -> },
    private val onUserSubtitleAction: () -> Unit = {},
    private val standbyFormat: (String) -> androidx.media3.common.Format? = { null },
    private val borrowedSubs: com.notdxbi.dxbi.tv.playback.BorrowedSubtitles? = null,
    private val seekPreviews: SeekPreviewController? = null,
) : Controls {

    private enum class Page { Main, Chapters, Subtitles, SubtitlesMore, SubtitleStyle, Audio, AudioMore, Sound, Speed, Quality, Picture, Party, Info }

    /** Quality: the other streams for this episode (the page's list, best match first). Picking one closes
     * this player and the page plays it from this second (PlaybackBus.veraSwitch, dxbi-tv.js) */
    // (VeraQualities: the same list as the TV's Quality, PlayerControls.kt)
    private val choices: List<VeraQuality> = VeraQualities.parse(stream)

    private val handler = Handler(Looper.getMainLooper())

    // Turning: the player follows the phone while its auto-rotate is on (FULL_USER), and stays put with its
    // rotation lock on. The upright/sideways button holds the way picked; once the phone itself is turned
    // that way, it follows the phone again (with the lock on it keeps the way picked).
    private var heldTo: Int? = null
    private val turner = object : android.view.OrientationEventListener(activity) {
        override fun onOrientationChanged(degrees: Int) {
            val held = heldTo ?: return
            if (degrees == ORIENTATION_UNKNOWN) return
            val upright = degrees <= 25 || degrees >= 335 || degrees in 155..205
            val sideways = degrees in 65..115 || degrees in 245..295
            if ((held == ActivityInfo.SCREEN_ORIENTATION_USER_PORTRAIT && upright) || (held == ActivityInfo.SCREEN_ORIENTATION_USER_LANDSCAPE && sideways)) {
                // (rotation lock on: FULL_USER would snap back to the locked way, so the picked way stays)
                if (android.provider.Settings.System.getInt(activity.contentResolver, android.provider.Settings.System.ACCELEROMETER_ROTATION, 1) == 0) return
                heldTo = null
                PlayerActivity.heldOrientation = null
                activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_FULL_USER
            }
        }
    }
    private var shown by mutableStateOf(false)
    // (Vera, REV 128: whether there's a next episode to go to can change while playing: a late "next" from the
    // page, or a watch party guest, who follows the host and gets no Next of their own)
    private var hasNextState by mutableStateOf(hasNext)
    private var nextTitleState by mutableStateOf(stream.optJSONObject("next")?.optString("title").orEmpty())
    private var playing by mutableStateOf(exo.isPlaying || exo.playWhenReady)
    private var actuallyPlaying by mutableStateOf(exo.isPlaying)
    private var firstFrameRendered by mutableStateOf(false)
    private var isBuffering by mutableStateOf(exo.playbackState == Player.STATE_BUFFERING)
    private var transitionLabel by mutableStateOf<String?>(null)
    private var page by mutableStateOf<Page?>(null)
    // what's drawn from the player, read again every quarter second while the controls are up
    private var now by mutableLongStateOf(0L)
    // the sheet's rows (ticks, values), read again after a pick or when the player's tracks or speed change: they
    // read the player, which Compose can't watch (and not with every quarter second: sorting a long list of
    // subtitles that often would cost)
    private var changes by androidx.compose.runtime.mutableIntStateOf(0)
    private fun picked() { now = System.currentTimeMillis(); changes++ }
    private var partyCode by mutableStateOf<String?>(null)
    // the gestures guide: shown the first time a video plays on this phone with a gesture on
    private var guide by mutableStateOf(
        !VeraGestures.guideSeen(activity) && VeraGestures.ALL.any { it.key != "resumeSame" && it != VeraGestures.REPLAY_SUBS && VeraGestures.on(activity, it.key) }
    )
    private var guideResumes = false
    private var partyPeople by mutableStateOf<List<String>>(emptyList())
    private var locked by mutableStateOf(false)
    private var unlockShown by mutableStateOf(false)
    private val hideUnlock = Runnable { unlockShown = false }

    private val prefs = VeraPlayerPrefs(activity, stream.optString("viewer"), stream.optString("veraTitle").ifEmpty { stream.optString("metaId") })
    // (a watch party plays at normal speed for everyone, whatever this viewer saved)
    internal val speed = VeraPlaySpeed(stream.optBoolean("party"), { prefs.speed }, { prefs.speed = it }, { exo.setPlaybackSpeed(it) })
    override val tracks = createExoTrackController(
        exo = exo,
        prefs = prefs,
        stream = stream,
        handler = handler,
        onAttachLateSubtitle = onAttachLateSubtitle,
        onUserSubtitleAction = onUserSubtitleAction,
        onStateChanged = { changes++ },
        // The video has none in the viewer's subtitle language (none came from addons either): subtitles stay off
        onNoSubtitles = { lang -> flash("No ${VeraSubtitles.label(lang, null).takeIf { it != "Subtitles" } ?: lang} subtitles", 2500) },
        standbyFormat = standbyFormat,
        mixed = { borrowed.mixed },
    )
    private var sizeFactor by mutableStateOf(prefs.subtitleSize ?: 1f)

    private val title = stream.optString("title")
    private val line2: String = stream.optString("subtitle").let { s ->
        val m = PLAYER_EPISODE_RE.find(s.trim()) ?: return@let s
        val (season, episode, name) = m.destructured
        "S$season · E$episode" + if (name.isNotEmpty() && name.length <= 24) " · $name" else ""
    }
    private val episodic = stream.optString("subtitle").isNotEmpty()
    // Atomically capture backdrop, status, and 40s timeout clock from VeraStarting (live or snapped) and clear handoff.
    private val initialHandoff = VeraStarting.takeHandoff()
    private val curtainBackdrop: String? = initialHandoff.backdropUrl?.takeIf { it.isNotBlank() }
        ?: stream.optString("background").ifBlank { stream.optString("poster").ifBlank { null } }
    private var curtainStatus by mutableStateOf(initialHandoff.statusText?.takeIf { it.isNotBlank() }
        ?: line2.ifBlank { "Starting stream…" })
    /** Another stream comes before this one showed a picture: the loading screen stays, and that player goes on with it */
    private var curtainHeld by mutableStateOf(false)
    /** Where the loading screen's words end, from the top in px */
    private var curtainWordsEnd by androidx.compose.runtime.mutableIntStateOf(0)
    private val curtainLumiStage: com.notdxbi.dxbi.tv.phone.ui.shared.LumiStagePhysics =
        initialHandoff.lumiStage ?: com.notdxbi.dxbi.tv.phone.ui.shared.LumiStagePhysics.forStyle(
            com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.startScreenStyle.value,
        )
    /** The ticket tapped in the stream list, going on here where the app's loading screen left it */
    private var curtainTicket by mutableStateOf(initialHandoff.ticket)
    private var curtainStartMs by mutableLongStateOf(initialHandoff.sinceMs.takeIf { it > 0L } ?: android.os.SystemClock.elapsedRealtime())
    private var curtainTimedOut by mutableStateOf(false)
    /** The video came after all, over the "taking too long" screen: there was no Lumi to say goodbye. */
    private var curtainRecovered = false

    // the intro, recap and credits (from the skip times), as parts of the bar
    private class Part(val type: String, val start: Double, val end: Double)
    private var parts by androidx.compose.runtime.mutableStateOf(
        stream.optJSONArray("skips")?.let { list ->
            (0 until list.length()).mapNotNull { i ->
                val o = list.optJSONObject(i) ?: return@mapNotNull null
                val type = o.optString("type")
                if (type !in SKIP_PART_TYPES) return@mapNotNull null
                Part(type, o.optDouble("start", 0.0), if (o.isNull("end")) -1.0 else o.optDouble("end", -1.0))
            }.sortedBy { it.start }
        }.orEmpty(),
    )

    private class SkipOverlay(val segment: Segment, val runsToEnd: Boolean, val onSkip: () -> Unit)
    private class UpNextOverlay(
        val title: String,
        val thumbnail: String,
        val secondsLeft: Int,
        val totalSeconds: Int,
        val onPlay: () -> Unit,
        val onDismiss: () -> Unit,
    )
    /** The offer to switch to a lighter stream or another source (VeraPlayback) */
    private class LighterOffer(val headline: String, val text: String, val onSwitch: () -> Unit, val onDismiss: () -> Unit)
    private var lighterOffer by mutableStateOf<LighterOffer?>(null)

    override fun lighterOffer(text: String?, onSwitch: () -> Unit, onDismiss: () -> Unit, headline: String) {
        lighterOffer = text?.let { LighterOffer(headline, it, onSwitch, onDismiss) }
    }

    override fun isCurtainTimedOut(): Boolean = curtainTimedOut

    private var skipOverlay by mutableStateOf<SkipOverlay?>(null)
    private var upNextOverlay by mutableStateOf<UpNextOverlay?>(null)
    private var chapters by mutableStateOf<List<VeraChapter>>(emptyList())
    /** Where the finger on the seek bar is, in the video */
    private var seekDragMs by mutableStateOf<Long?>(null)

    /** What shows above the finger. None: the plain time, and everything else stays where it is. */
    private fun seekPreview(): SeekPreviewFrame {
        val sp = seekPreviews ?: return SeekPreviewFrame.None
        val at = seekDragMs ?: return SeekPreviewFrame.None
        @Suppress("UNUSED_EXPRESSION") sp.generation // (read, so that a new picture shows)
        return sp.frameAt(at)
    }

    override val drawsOverlays: Boolean = true

    override fun skipState(segment: Segment?, runsToEnd: Boolean, onSkip: () -> Unit) {
        skipOverlay = segment?.let { SkipOverlay(it, runsToEnd, onSkip) }
    }

    override val upNextCanShow: Boolean get() = veraUpNextCanShow(shown, locked, sheetOpen = page != null, guideOpen = guide)

    override fun upNextState(visible: Boolean, title: String, thumbnail: String, secondsLeft: Int, totalSeconds: Int, onPlay: () -> Unit, onDismiss: () -> Unit) {
        upNextOverlay = if (visible) UpNextOverlay(title, thumbnail, secondsLeft, totalSeconds, onPlay, onDismiss) else null
    }

    override fun skipsUpdated(list: List<Segment>) {
        parts = list.map { Part(it.type, it.start, it.end) }.sortedBy { it.start }
    }

    override fun chaptersUpdated(list: List<VeraChapter>, durationMs: Long) {
        chapters = list
        if (list.isEmpty() && page == Page.Chapters) page = Page.Main
    }

    override fun lateSubtitlesUpdated(list: List<LateSubtitle>) {
        val had = tracks.subtitleChoices().mapNotNullTo(HashSet()) { it.url }
        val new = list.map { it.url }.filter { it !in had }
        if (openLanguage != null) cameLate = cameLate + new
        val shown = page == Page.Subtitles || page == Page.SubtitlesMore
        val before = if (shown) subtitleRowKeys() else emptyList()
        tracks.onLateSubtitlesUpdated(list)
        if (shown) subtitleRowsMovedAt = com.notdxbi.dxbi.tv.playback.BorrowSubtitleRules.movedAt(before, subtitleRowKeys(), subtitleRowsMovedAt, android.os.SystemClock.uptimeMillis())
    }

    /** The rows the Subtitles menu has on screen, from the top */
    private fun subtitleRowKeys(): List<String> {
        val all = subtitleLanguages()
        val rows = VeraLanguageMenu.look(subtitleMenu.rows, all, subtitleMenu.wanted, null)
        val keys = if (page == Page.SubtitlesMore) rows.more else rows.main + (if (rows.more.isEmpty()) emptyList() else listOf("more"))
        return keys + all.firstOrNull { it.key == openLanguage }?.versions.orEmpty().indices.map { "version $it" }
    }

    override fun lateSubtitleFailed(sub: LateSubtitle) = tracks.onLateSubtitleFailed(sub)

    /** A tap while locked: the lock button, where it always is, for a few seconds */
    fun showUnlock() {
        unlockShown = true
        handler.removeCallbacks(hideUnlock)
        handler.postDelayed(hideUnlock, 3000)
    }

    private fun lock() {
        locked = true
        onLock()
    }

    private fun unlock() {
        locked = false
        unlockShown = false
        onUnlock()
        // (an Up next card that waited behind the lock comes first: in the last seconds the buttons would hide it until the end)
        if (upNextOverlay == null) show()
    }

    private val autoHide = Runnable { if (page == null) hide() }
    private val tick = object : Runnable {
        override fun run() {
            now = System.currentTimeMillis()
            handler.postDelayed(this, 250)
        }
    }

    // the remembered choices, once the player knows its tracks (unified with TV in PlayerTrackController)
    private val trackListener = object : Player.Listener {
        override fun onTracksChanged(tracks: Tracks) {
            // (a subtitle or audio pick lands here a moment after the tap; addons' subtitles arrive here too)
            changes++
            this@PhoneControls.tracks.onTracksChanged()
        }
        override fun onPlaybackParametersChanged(playbackParameters: androidx.media3.common.PlaybackParameters) { changes++ }
        override fun onPlaybackStateChanged(playbackState: Int) {
            isBuffering = playbackState == Player.STATE_BUFFERING
            // Audio-only streams never fire onRenderedFirstFrame; dismiss pre-video curtain once ready.
            if (playbackState == Player.STATE_READY && !firstFrameRendered &&
                exo.videoFormat == null && exo.currentTracks.groups.none { it.type == C.TRACK_TYPE_VIDEO }
            ) {
                firstFrameRendered = true
            }
        }
        override fun onIsPlayingChanged(isPlaying: Boolean) {
            actuallyPlaying = isPlaying
            playing = exo.playWhenReady || isPlaying
        }
        override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) { playing = playWhenReady }
    }

    private var bottomBarHeightPx by mutableStateOf(0)

    private val subtitleLayoutListener = android.view.View.OnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
        if (shown && !locked && page == null) syncSubtitleLift(animate = false)
    }

    private fun syncSubtitleLift(animate: Boolean) {
        val sv = playerView.subtitleView ?: return
        val overlay = playerView.overlayFrameLayout ?: return
        val ty = if (!shown || locked || page != null) 0f else VeraSubtitles.liftPx(
            playerHeightPx = playerView.height,
            subBottomPx = overlay.top + sv.bottom,
            barHeightPx = bottomBarHeightPx.toFloat(),
        )
        sv.animate().cancel()
        if (!animate || com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm.isOn(activity)) sv.translationY = ty
        else sv.animate().translationY(ty).setDuration(220L).setInterpolator(android.view.animation.PathInterpolator(.2f, 0f, 0f, 1f)).start()
    }

    init {
        // Phone uses Projection Darkroom pre-first-frame curtain & anti-flicker tungsten rebuffer arc instead of stock Media3 white spinner.
        playerView.setShowBuffering(PlayerView.SHOW_BUFFERING_NEVER)
        val view = ComposeView(activity).apply { setContent { Ui() } }
        // over the picture, under the skip button, up next card and messages
        (playerView.parent as ViewGroup).addView(view, 1, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        prefs.sound?.let { name -> SoundMode.MODES.firstOrNull { it.label == name }?.let { sound.mode = it } }
        prefs.fit?.let { playerView.resizeMode = it }
        prefs.zoom?.let { zoom.set(it) }
        // (after the player has drawn Stremio's subtitle style, which sets the size this scales)
        playerView.post { applySize() }
        playerView.addOnLayoutChangeListener(subtitleLayoutListener)
        playerView.subtitleView?.addOnLayoutChangeListener(subtitleLayoutListener)
        // (PlayerActivity.onCreate keeps a way held for the next episode only with the lock on; it's held here too)
        val carried = PlayerActivity.heldOrientation
        heldTo = carried
        activity.requestedOrientation = carried ?: ActivityInfo.SCREEN_ORIENTATION_FULL_USER
        if (turner.canDetectOrientation()) turner.enable()
        exo.addListener(trackListener)
        tracks.restoreIfReady()
    }

    override val visible get() = shown
    override val panelOpen get() = page != null

    override fun show() {
        if (!shown) {
            shown = true
            handler.post(tick)
        }
        poke()
    }

    override fun hide() {
        page = null
        shown = false
        handler.removeCallbacks(tick)
        handler.removeCallbacks(autoHide)
    }

    override fun poke() {
        handler.removeCallbacks(autoHide)
        handler.postDelayed(autoHide, 5000)
    }

    override fun release() {
        turner.disable()
        exo.removeListener(trackListener)
        tracks.release()
        playerView.removeOnLayoutChangeListener(subtitleLayoutListener)
        playerView.subtitleView?.removeOnLayoutChangeListener(subtitleLayoutListener)
        playerView.subtitleView?.let {
            it.animate().cancel()
            it.translationY = 0f
        }
        handler.removeCallbacksAndMessages(null)
    }

    override fun closePanel(): Boolean {
        val p = page ?: return false
        page = above(p)
        if (page == null) poke()
        return true
    }

    override fun panelKey(code: Int) = false

    override fun party(on: Boolean, code: String, people: List<String>) {
        speed.party(on)
        partyCode = if (on) code else null
        partyPeople = people
    }

    override fun fit(widthDp: Int, upright: Boolean) {}

    override fun setHasNext(hasNext: Boolean, title: String) {
        hasNextState = hasNext
        if (title.isNotEmpty()) nextTitleState = title
    }

    override fun onFirstFrameRendered() {
        curtainRecovered = curtainTimedOut
        firstFrameRendered = true
        curtainTimedOut = false
    }

    override fun showTransitionOverlay(label: String): Boolean {
        shown = false
        page = null
        skipOverlay = null
        upNextOverlay = null
        isBuffering = false
        lighterOffer = null
        // (still on the loading screen: it stays as it is and only says what comes, rather than Lumi leaving for a
        // spinner and coming back with the next player)
        if (!firstFrameRendered && !curtainTimedOut) {
            curtainHeld = true
            // (no words: the other player is there already)
            if (label.isNotBlank()) {
                curtainStatus = label
                VeraStarting.carry(curtainBackdrop, label, curtainLumiStage)
            }
        } else {
            transitionLabel = label
        }
        return true
    }

    // (state: a menu opened again while its page is still on its way out is drawn anew)
    private var subtitleMenu by mutableStateOf(LanguageMenu(emptyList()))
    private var audioMenu by mutableStateOf(LanguageMenu(emptyList()))
    /** The language whose versions are open */
    private var openLanguage by mutableStateOf<String?>(null)
    /** Subtitles that came in while a language was open in this menu */
    private var cameLate by mutableStateOf(emptySet<String>())
    private var subtitleRowsMovedAt = -com.notdxbi.dxbi.tv.playback.BorrowSubtitleRules.SETTLE_ROWS_MS

    /** Subtitles or Audio, from the first page */
    private fun languages(p: Page) {
        // (the other one can still be on its way out)
        if (p == Page.Audio) audioMenu = LanguageMenu(tracks.audioMenuLanguages()) else subtitleMenu = LanguageMenu(tracks.subtitleMenuLanguages())
        openLanguage = null
        cameLate = emptySet()
        page = p
    }

    private fun open(p: Page) {
        page = p
        handler.removeCallbacks(autoHide)
    }

    // -----------------------------------------------------------------------------------------------
    // Subtitles and audio (unified with TV in PlayerTrackController)

    /** CC: on (Auto's pick, or the language last chosen for this title) or off; remembered for this title */
    private fun toggleSubtitles() {
        when (tracks.toggleSubtitles()) {
            PlayerTrackController.ToggleSubtitleResult.TURNED_OFF -> {
                flash("Subtitles off", 900)
                picked()
            }
            PlayerTrackController.ToggleSubtitleResult.TURNED_ON -> {
                flash("Subtitles on", 900)
                picked()
            }
            PlayerTrackController.ToggleSubtitleResult.NONE_AVAILABLE -> {
                flash("No subtitles found", 1500)
            }
        }
    }

    private fun applySize() {
        val style = stream.optJSONObject("subtitleStyle")
        val base = SubtitleView.DEFAULT_TEXT_SIZE_FRACTION * ((style?.optDouble("size", 100.0) ?: 100.0).coerceIn(50.0, 300.0) / 100).toFloat()
        subtitleTextSize(base * sizeFactor)
    }

    // -----------------------------------------------------------------------------------------------

    @Composable
    private fun Ui() {
        // a press shows (a white ripple): the player has no Material theme, and Compose's own press mark is a dark
        // tint that doesn't show on the black sheet, so its choices gave no sign of a touch
        androidx.compose.runtime.CompositionLocalProvider(
            androidx.compose.foundation.LocalIndication provides androidx.compose.material3.ripple(color = Color.White),
        ) { UiContent() }
    }

    // (how deep a sheet page is: deeper ones come in from the right, as a step forward, and going back from the left)
    private fun depthOf(p: Page): Int = above(p)?.let { depthOf(it) + 1 } ?: 0

    /** The page Back goes to; null: it closes the sheet */
    private fun above(p: Page): Page? = when (p) {
        Page.Main -> null
        Page.SubtitlesMore, Page.SubtitleStyle -> Page.Subtitles
        Page.AudioMore, Page.Sound -> Page.Audio
        else -> Page.Main
    }

    @Composable
    private fun UiContent() {
        val calm = VeraCalm.current()
        val sideways = LocalConfiguration.current.let { it.screenWidthDp > it.screenHeightDp }
        val barVisible = shown && !locked && page == null && firstFrameRendered
        LaunchedEffect(barVisible, bottomBarHeightPx) { syncSubtitleLift(animate = true) }

        // Carry over the 40s timeout ceiling into the player's pre-first-frame curtain so a stalled torrent is never a dead end.
        LaunchedEffect(firstFrameRendered, curtainTimedOut, curtainStartMs, curtainHeld) {
            if (firstFrameRendered || curtainTimedOut || curtainHeld) return@LaunchedEffect
            while (!firstFrameRendered) {
                if (android.os.SystemClock.elapsedRealtime() - curtainStartMs >= VeraStarting.TIMEOUT_MS) {
                    curtainTimedOut = true
                    break
                }
                kotlinx.coroutines.delay(150L)
            }
        }

        // Anti-flicker mid-playback rebuffer state (works both while playing and when seeking paused; 500ms show delay, 600ms min hold).
        var showRebuffer by remember { mutableStateOf(false) }
        var rebufferShownAtMs by remember { mutableLongStateOf(0L) }
        val activelyBuffering = firstFrameRendered && isBuffering
        LaunchedEffect(activelyBuffering) {
            if (activelyBuffering) {
                if (!showRebuffer) {
                    kotlinx.coroutines.delay(500L)
                    rebufferShownAtMs = android.os.SystemClock.elapsedRealtime()
                    showRebuffer = true
                }
            } else if (showRebuffer) {
                val held = android.os.SystemClock.elapsedRealtime() - rebufferShownAtMs
                val remain = (600L - held).coerceAtLeast(0L)
                if (remain > 0L) kotlinx.coroutines.delay(remain)
                showRebuffer = false
            }
        }

        Box(Modifier.fillMaxSize()) {
            // Exit strictly faster than enter per DESIGN.md §7.
            val controlsIn = if (calm) androidx.compose.animation.EnterTransition.None else fadeIn(tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut))
            val controlsOut = if (calm) androidx.compose.animation.ExitTransition.None else fadeOut(tween(VeraMotion.Dur.Exit, easing = VeraMotion.Accelerate))

            // Identical shared VeraPreVideoCurtain composable continuing seamlessly from VeraStarting (same backdrop,
            // aperture, BrandAmber arc, typography, on-screen Back exit, and 40s timeout recovery), dissolving out in 180ms
            // the exact millisecond ExoPlayer commits frame 1. With Lumi on it, the curtain fades itself in the same time and
            // Lumi ducks out in front of the picture. Only for the picture: a stream that failed fades like any other.
            val lumiOn = !calm && VeraLook.startScreenStyle.value.startsWith("lumi")
            val lumiLeaves = lumiOn && firstFrameRendered && !curtainRecovered
            AnimatedVisibility(
                visible = !firstFrameRendered && transitionLabel == null,
                enter = androidx.compose.animation.EnterTransition.None,
                exit = if (calm || lumiLeaves) androidx.compose.animation.ExitTransition.None
                    else fadeOut(tween(LumiGoodbye.MS, easing = VeraMotion.EaseOut)),
            ) {
                // AnimatedVisibility waits for this one before it takes the curtain away.
                val leaving = if (!lumiOn) null else transition.animateFloat(
                    transitionSpec = { tween(LumiGoodbye.MS, easing = LinearEasing) }, label = "lumiGoodbye",
                ) { if (it == EnterExitState.PostExit) 1f else 0f }
                androidx.compose.runtime.DisposableEffect(Unit) { onDispose { curtainTicket = null } }
                VeraPreVideoCurtain(
                    titleText = title.ifBlank { null },
                    statusText = curtainStatus,
                    backdropUrl = curtainBackdrop,
                    apertureIntensity = veraStageBeamIntensity(curtainStatus),
                    calm = calm,
                    timedOut = curtainTimedOut,
                    // (this player has closed already while the next one is on its way: Back gives that one up)
                    onBack = { if (curtainHeld) activity.onBackPressedDispatcher.onBackPressed() else leave(false) },
                    stagePhysics = curtainLumiStage,
                    ticket = curtainTicket?.takeIf { !curtainHeld },
                    onWordsEnd = { curtainWordsEnd = it },
                    exit = { if (lumiLeaves) leaving?.value ?: 0f else 0f },
                    onRetry = {
                        curtainTimedOut = false
                        curtainStartMs = android.os.SystemClock.elapsedRealtime()
                        exo.stop()
                        exo.prepare()
                        onPlay()
                    },
                )
            }

            // Next-episode / stream-switch transition scrim over the frozen last video frame (kept via setKeepContentOnPlayerReset).
            AnimatedVisibility(
                visible = transitionLabel != null,
                enter = if (calm) androidx.compose.animation.EnterTransition.None else fadeIn(tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut)),
                exit = androidx.compose.animation.ExitTransition.None,
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(VeraTokens.ObsidianGround.copy(alpha = 0.84f))
                        .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null, onClick = {}),
                    contentAlignment = Alignment.Center,
                ) {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        modifier = Modifier.padding(horizontal = 28.dp),
                    ) {
                        VeraCinemaArc(size = 28.dp, strokeWidth = 2.dp, color = VeraTokens.BrandAmber)
                        val lbl = transitionLabel.orEmpty()
                        if (lbl.isNotBlank()) {
                            Spacer(Modifier.height(16.dp))
                            Text(
                                lbl,
                                color = VeraTokens.Ivory,
                                fontSize = 14.sp,
                                lineHeight = 20.sp,
                                fontWeight = FontWeight.Medium,
                                textAlign = TextAlign.Center,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
            }

            AnimatedVisibility(locked && unlockShown, modifier = Modifier.align(Alignment.TopCenter), enter = controlsIn, exit = controlsOut) { Unlock(Modifier) }
            AnimatedVisibility(barVisible, enter = controlsIn, exit = controlsOut) {
                Box(Modifier.fillMaxSize()) {
                    // shading so white controls read over any picture (draws only: touches go through to the video)
                    Box(Modifier.fillMaxSize().background(Brush.verticalGradient(0f to Color.Black.copy(alpha = 0.72f), 0.24f to Color.Transparent, 0.6f to Color.Transparent, 1f to Color.Black.copy(alpha = 0.85f))))
                    TopBar(Modifier.align(Alignment.TopCenter))
                    val hideForPreview = seekPreview() != SeekPreviewFrame.None
                    val chromeDragAlpha by animateFloatAsState(
                        targetValue = if (hideForPreview) 0f else 1f,
                        animationSpec = if (calm) snap() else tween(if (hideForPreview) VeraMotion.Dur.Exit else VeraMotion.Dur.Ui, easing = if (hideForPreview) VeraMotion.Accelerate else VeraMotion.EaseOut),
                        label = "preview chrome fade",
                    )
                    Center(Modifier.align(Alignment.Center).graphicsLayer { alpha = chromeDragAlpha }, big = sideways)
                    Bottom(Modifier.align(Alignment.BottomCenter).onSizeChanged { bottomBarHeightPx = it.height }, sideways)
                }
            }
            // Minimal cinema-grade mid-playback rebuffer arc (visible both when chrome is hidden AND during seeks while bar is open; no Lumi over active video).
            AnimatedVisibility(
                visible = showRebuffer,
                modifier = Modifier.align(Alignment.Center),
                enter = if (calm) androidx.compose.animation.EnterTransition.None else fadeIn(tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut)),
                exit = if (calm) androidx.compose.animation.ExitTransition.None else fadeOut(tween(VeraMotion.Dur.Exit, easing = VeraMotion.Accelerate)),
            ) {
                Box(
                    Modifier
                        .size(if (barVisible) 76.dp else 52.dp)
                        .clip(CircleShape)
                        .background(Color.Black.copy(alpha = if (barVisible) 0.68f else 0.55f)),
                    contentAlignment = Alignment.Center,
                ) {
                    VeraCinemaArc(size = if (barVisible) 34.dp else 28.dp, strokeWidth = 2.2.dp, color = Color(accent))
                }
            }
            LighterOfferOverlay(sideways)
            SkipPillOverlay(sideways, Modifier.align(Alignment.BottomEnd))
            UpNextCardOverlay(sideways, Modifier.align(if (sideways) Alignment.BottomEnd else Alignment.BottomCenter))
            val open = page
            if (open == Page.Subtitles || open == Page.SubtitlesMore) DisposableEffect(Unit) {
                borrowedSubs?.menu(true)
                onDispose { borrowedSubs?.menu(false) }
            }
            val sheet = rememberVeraPulledSheet(open != null) { page = null; poke() }
            if (open != null || sheet.here) {
                // the video darkens as the sheet comes up and clears with it; tapping beside the sheet closes it
                Box(
                    Modifier.fillMaxSize().drawBehind { drawRect(VeraTokens.Scrim, alpha = 1f - sheet.out) }
                        .then(if (open != null) Modifier.pointerInput(Unit) { detectTapGestures { page = null; poke() } } else Modifier),
                )
                val screenH = LocalConfiguration.current.screenHeightDp.dp
                val sheetShape = RoundedCornerShape(topStart = VeraRadius.Sheet, topEnd = VeraRadius.Sheet)
                Box(
                    Modifier.align(Alignment.BottomCenter)
                        .then(if (sideways) Modifier.fillMaxWidth(0.5f).widthIn(max = 380.dp) else Modifier.fillMaxWidth())
                        .heightIn(max = screenH * (if (sideways) 0.84f else 0.6f))
                        .onSizeChanged { sheet.height = it.height }
                        // (a pull down, from its handle or its list's top, takes the sheet with it)
                        .nestedScroll(sheet.list)
                        .graphicsLayer { translationY = sheet.out * size.height }
                        // (after the move, so only the sheet where it shows takes a touch: above it, while it comes up
                        // or springs back, a tap reaches the dimmed video and closes it. Compose measures each move in
                        // the layer's current place, so the pull still follows the finger one to one)
                        .draggable(rememberDraggableState { sheet.drag(it) }, Orientation.Vertical, enabled = open != null, onDragStopped = { sheet.letGo(it) })
                        .clip(sheetShape).background(Dx.Surface)
                        // sideways the sheet sits in the middle, clear of the camera cutout: only keep the bottom gap;
                        // upright it sits at the bottom, so the camera's gap at the top would only be an empty band in it
                        .windowInsetsPadding(if (sideways) WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom) else WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal))
                        .pointerInput(Unit) { detectTapGestures { } },
                ) {
                    // (while the sheet slides away the page is already none: it keeps the page it had, rather than
                    // sliding back to the first one on its way out)
                    val last = remember { arrayOf(Page.Main) }
                    if (open != null) last[0] = open
                    // a step to another page slides, and the sheet's height follows it rather than jumping (Compose
                    // itself makes these instant with Android's "Remove animations" on)
                    Column {
                        // (the handle belongs to the sheet: it stays put while its pages step)
                        VeraSheetHandle(Modifier.semantics { dismiss { page = null; poke(); true } })
                        androidx.compose.animation.AnimatedContent(
                            targetState = last[0],
                            transitionSpec = {
                                val forward = depthOf(targetState) >= depthOf(initialState)
                                (veraStepIn(forward) togetherWith veraStepOut(forward))
                                    .using(androidx.compose.animation.SizeTransform(clip = true) { _, _ -> VeraMotion.fluid() })
                            },
                            label = "sheet page",
                        ) { p ->
                            // (Android's stretch would take the pull at the list's top: the sheet moves instead)
                            androidx.compose.runtime.CompositionLocalProvider(androidx.compose.foundation.LocalOverscrollConfiguration provides null) { Sheet(p) }
                        }
                    }
                }
            }
            // the gestures guide, once on this phone (VeraGestureGuide): the video waits under it, unless in a
            // watch party (pausing there would pause everyone)
            if (guide) {
                // (the page tells the player about a party a second or so after it opens: the pause waits for that,
                // and a party that shows up after all plays on)
                androidx.compose.runtime.LaunchedEffect(Unit) {
                    kotlinx.coroutines.delay(1500)
                    if (partyCode == null && exo.playWhenReady) { guideResumes = true; exo.playWhenReady = false }
                }
                androidx.compose.runtime.LaunchedEffect(partyCode) {
                    if (partyCode != null && guideResumes) { guideResumes = false; exo.playWhenReady = true }
                }
            }
            AnimatedVisibility(guide, enter = controlsIn, exit = controlsOut) {
                com.notdxbi.dxbi.tv.phone.ui.shared.VeraGestureGuide(VeraGestures.state(activity)) {
                    VeraGestures.guideDone(activity)
                    guide = false
                    if (guideResumes) { guideResumes = false; exo.playWhenReady = true }
                }
            }
        }
    }

    @Composable
    private fun TopBar(modifier: Modifier) {
        Row(modifier.fillMaxWidth().windowInsetsPadding(WindowInsets.safeDrawing).padding(horizontal = 8.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Button(VeraUiIcons.ArrowBack, "Back", size = 48.dp) { leave(false) }
            Column(Modifier.weight(1f).padding(horizontal = 8.dp)) {
                Text(title, color = Color.White, style = TextStyle(fontFamily = VeraHeading, fontWeight = FontWeight.Bold, fontSize = 22.sp), maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (line2.isNotEmpty()) Text(line2, color = VeraTokens.Video.Secondary, fontSize = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            if (canCast()) CastIcon()
            Button(VeraUiIcons.Settings, "Settings", size = 48.dp) { open(Page.Main) }
            Button(VeraUiIcons.LockOpen, "Lock the screen", size = 48.dp) { lock() }
        }
    }

    @Composable
    private fun CastIcon() {
        AndroidView(
            factory = { ctx ->
                androidx.mediarouter.app.MediaRouteButton(android.view.ContextThemeWrapper(ctx, androidx.mediarouter.R.style.Theme_MediaRouter)).also {
                    com.google.android.gms.cast.framework.CastButtonFactory.setUpMediaRouteButton(ctx, it)
                }
            },
            modifier = Modifier.size(48.dp),
        )
    }

    /** While locked: nothing but the lock, in the lock button's place */
    @Composable
    private fun Unlock(modifier: Modifier) {
        Row(modifier.fillMaxWidth().windowInsetsPadding(WindowInsets.safeDrawing).padding(horizontal = 8.dp, vertical = 6.dp), horizontalArrangement = Arrangement.End) {
            Box(Modifier.size(48.dp).veraPress(0.9f).clip(CircleShape).background(Color(accent)).clickable { unlock() }, contentAlignment = Alignment.Center) {
                Icon(VeraUiIcons.Lock, contentDescription = "Unlock the screen", tint = com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens.onColour(Color(accent)), modifier = Modifier.size(26.dp))
            }
        }
    }

    @Composable
    private fun Center(modifier: Modifier, big: Boolean) {
        val gap = if (big) 56.dp else 36.dp
        Row(modifier, verticalAlignment = Alignment.CenterVertically) {
            Button(VeraUiIcons.Replay10, "Back 10 seconds", size = 52.dp) { seek(-1); poke() }
            Spacer(Modifier.width(gap))
            Box(
                Modifier.size(76.dp).veraPress(0.92f).clip(CircleShape).background(Color.Black.copy(alpha = 0.35f))
                    // (one name, the current one: while the two shapes cross TalkBack would read both)
                    .semantics { contentDescription = if (playing) "Pause" else "Play" }
                    .clickable(role = Role.Button) {
                        if (exo.playWhenReady) exo.pause() else onPlay()
                        playing = exo.playWhenReady
                        now = System.currentTimeMillis()
                        poke()
                    },
                contentAlignment = Alignment.Center,
            ) {
                // (one shape turns into the other, rather than swapping)
                androidx.compose.animation.AnimatedContent(
                    playing,
                    transitionSpec = {
                        (fadeIn(tween(VeraMotion.Dur.Exit, easing = VeraMotion.EaseOut)) + scaleIn(VeraMotion.fluid(), initialScale = 0.72f)) togetherWith
                            (fadeOut(tween(VeraMotion.Dur.Press, easing = VeraMotion.Accelerate)) + scaleOut(tween(VeraMotion.Dur.Press, easing = VeraMotion.Accelerate), targetScale = 0.72f)) using null
                    },
                    label = "play or pause",
                ) { playing ->
                    Icon(if (playing) VeraUiIcons.Pause else VeraUiIcons.Play, contentDescription = null, tint = Color.White, modifier = Modifier.size(54.dp))
                }
            }
            Spacer(Modifier.width(gap))
            Button(VeraUiIcons.Forward10, "Forward 10 seconds", size = 52.dp) { seek(+1); poke() }
        }
    }

    // which part of the episode it's in: "Intro", "Recap", "Credits", else the chapter's name, else "Episode" in landscape (films: nothing)
    private fun partLabel(positionS: Double, durationS: Double, sideways: Boolean): String {
        val p = parts.firstOrNull { positionS >= it.start && positionS < (if (it.end < 0) durationS else it.end) }
        return when (p?.type) {
            "intro" -> "Intro"
            "recap" -> "Recap"
            "credits" -> "Credits"
            else -> VeraChapters.chapterAt(chapters, (positionS * 1000.0).toLong())?.title?.takeIf { it.isNotEmpty() }
                ?: if (episodic && sideways) "Episode" else ""
        }
    }

    @Composable
    private fun Bottom(modifier: Modifier, sideways: Boolean) {
        @Suppress("UNUSED_EXPRESSION") now // (read here, so this part redraws with the player)
        val duration = exo.duration.takeIf { it != C.TIME_UNSET && it > 0 } ?: 0L
        Column(modifier.fillMaxWidth().windowInsetsPadding(WindowInsets.safeDrawing).padding(horizontal = 16.dp, vertical = 4.dp)) {
            // the time sits just over the bar, the buttons level with it (as YouTube's do).
            // Vera (REV 129): [time] [· part · ends]  [Next] | [CC] [Upright/Sideways]; 48 dp to tap each, and on a
            // 360 dp phone at 1.3x text the time itself never shortens (only the part and end time do)
            val calm = VeraCalm.current()
            val hideRowForPreview = seekPreview() != SeekPreviewFrame.None
            val rowDragAlpha by animateFloatAsState(
                targetValue = if (hideRowForPreview) 0f else 1f,
                animationSpec = if (calm) snap() else tween(if (hideRowForPreview) VeraMotion.Dur.Exit else VeraMotion.Dur.Ui, easing = if (hideRowForPreview) VeraMotion.Accelerate else VeraMotion.EaseOut),
                label = "preview row fade",
            )
            Row(Modifier.fillMaxWidth().graphicsLayer { alpha = rowDragAlpha }, verticalAlignment = Alignment.CenterVertically) {
                val label = partLabel(exo.currentPosition / 1000.0, duration / 1000.0, sideways)
                val sep = if (sideways) "  ·  " else " · "
                val extra = (if (label.isNotEmpty()) "$sep$label" else "") + (if (showClock && duration > 0) "$sep" + endsAt() else "")
                Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        if (duration > 0) "${clock(exo.currentPosition)} / ${clock(duration)}" else clock(exo.currentPosition),
                        color = Color.White, fontSize = 13.sp, maxLines = 1, softWrap = false,
                    )
                    if (extra.isNotEmpty()) Text(
                        extra, color = VeraTokens.Video.Secondary, fontSize = 13.sp, maxLines = 1, softWrap = false,
                        overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false),
                    )
                }
                if (hasNextState) {
                    val nextLabel = if (nextTitleState.isNotEmpty()) "Next episode: $nextTitleState" else "Next episode"
                    if (sideways) {
                        // a compact 34 dp tonal pill inside a 48 dp touch target; ripple stays clipped to the pill
                        val nextInteraction = remember { MutableInteractionSource() }
                        Box(
                            Modifier
                                .height(48.dp)
                                .veraPress(0.94f)
                                .clickable(interactionSource = nextInteraction, indication = null, role = Role.Button) { leave(true) },
                            contentAlignment = Alignment.Center,
                        ) {
                            Row(
                                Modifier
                                    .height(34.dp)
                                    .clip(CircleShape)
                                    .background(VeraTokens.Video.Fill)
                                    .indication(nextInteraction, LocalIndication.current)
                                    .padding(start = 10.dp, end = 14.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Icon(VeraUiIcons.SkipNext, contentDescription = nextLabel, tint = Color.White, modifier = Modifier.size(18.dp))
                                Spacer(Modifier.width(6.dp))
                                Text("Next", color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.Medium, maxLines = 1, softWrap = false,
                                    modifier = Modifier.clearAndSetSemantics {})
                            }
                        }
                        Spacer(Modifier.width(8.dp))
                    } else {
                        BarIcon(VeraUiIcons.SkipNext, nextLabel) { leave(true) }
                        Spacer(Modifier.width(4.dp))
                    }
                    Box(Modifier.width(1.dp).height(16.dp).background(VeraTokens.Video.Rule))
                    Spacer(Modifier.width(4.dp))
                }
                val on = tracks.subtitlesOn()
                Box(Modifier.size(48.dp).veraPress(0.9f).clip(CircleShape).clickable(role = Role.Button) { toggleSubtitles(); poke() }, contentAlignment = Alignment.Center) {
                    Icon(if (on) VeraUiIcons.Subtitles else VeraUiIcons.SubtitlesOff, contentDescription = if (on) "Subtitles off" else "Subtitles on", tint = Color.White, modifier = Modifier.size(24.dp))
                    if (on) Box(Modifier.align(Alignment.BottomCenter).padding(bottom = 9.dp).width(16.dp).height(2.5.dp).clip(CircleShape).background(Color(accent)))
                }
                BarIcon(if (sideways) VeraUiIcons.FullscreenExit else VeraUiIcons.Fullscreen, if (sideways) "Upright" else "Sideways") {
                    val held = if (sideways) ActivityInfo.SCREEN_ORIENTATION_USER_PORTRAIT else ActivityInfo.SCREEN_ORIENTATION_USER_LANDSCAPE
                    heldTo = held
                    PlayerActivity.heldOrientation = held
                    activity.requestedOrientation = held
                    poke()
                }
            }
            SeekBar(duration, sideways)
        }
    }

    /**
     * The offer to switch to a lighter stream. On the loading screen it's under the title's words upright, and in the bottom
     * left corner sideways, where Lumi (in the middle) doesn't come. Over the video it's in that corner too, above the bar
     * and clear of Skip. The "taking too long" screen has buttons of its own: not there.
     */
    @Composable
    private fun androidx.compose.foundation.layout.BoxScope.LighterOfferOverlay(sideways: Boolean) {
        val calm = VeraCalm.current()
        // (a stream that stops is the more urgent of the two)
        // (while it's listened to only the menu offers it)
        val other = borrowed.offer?.takeIf { borrowed.syncing == null }
        val current = lighterOffer ?: remember(other) {
            other?.let {
                if (it.anyway) LighterOffer("Couldn't sync the ${it.language.name} audio", "Play anyway", borrowed::takeOffer, borrowed::leaveOffer)
                else LighterOffer("Only another stream has ${it.language.name}", "Tap to switch", borrowed::takeOffer, borrowed::leaveOffer)
            }
        }
        val last = remember { arrayOf<LighterOffer?>(null) }
        if (current != null) last[0] = current
        val show = current != null && !locked && page == null && !guide && transitionLabel == null && !curtainHeld && !curtainTimedOut
        val underWords = !firstFrameRendered && !sideways
        val lift by animateDpAsState(
            targetValue = (if (shown && firstFrameRendered) 88.dp else if (sideways) 22.dp else 26.dp) + if (!sideways && skipOverlay != null) 54.dp else 0.dp,
            animationSpec = if (calm) snap() else VeraMotion.fluid(),
            label = "offer lift",
        )
        val enter = if (calm) androidx.compose.animation.EnterTransition.None else fadeIn(tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut)) + slideInVertically(tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut)) { it / 4 }
        val exit = if (calm) androidx.compose.animation.ExitTransition.None else fadeOut(tween(VeraMotion.Dur.Exit, easing = VeraMotion.Accelerate))
        AnimatedVisibility(
            visible = show && underWords,
            modifier = Modifier.align(Alignment.TopCenter)
                .offset { androidx.compose.ui.unit.IntOffset(0, curtainWordsEnd + 16.dp.roundToPx()) }
                .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal))
                .padding(horizontal = 16.dp),
            enter = enter, exit = exit,
        ) { last[0]?.let { LighterOfferPill(it, enabled = show) } }
        AnimatedVisibility(
            visible = show && !underWords && upNextOverlay == null,
            modifier = Modifier.align(Alignment.BottomStart)
                .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal))
                .padding(start = if (sideways) 20.dp else 16.dp, end = 16.dp, bottom = lift),
            enter = enter, exit = exit,
        ) { last[0]?.let { LighterOfferPill(it, enabled = show) } }
    }

    @Composable
    private fun LighterOfferPill(offer: LighterOffer, enabled: Boolean) {
        val view = LocalView.current
        val shape = RoundedCornerShape(26.dp)
        Row(
            Modifier.widthIn(max = 360.dp).heightIn(min = 52.dp).shadow(8.dp, shape).clip(shape)
                .background(VeraTokens.CinemaGlass).border(1.dp, veraCinemaRimBrush, shape)
                .semantics { liveRegion = androidx.compose.ui.semantics.LiveRegionMode.Polite },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(
                Modifier.weight(1f, fill = false).heightIn(min = 52.dp)
                    .clickable(enabled = enabled, role = Role.Button) {
                        VeraHaptics.tick(view)
                        offer.onSwitch()
                    }
                    .padding(start = 20.dp, end = 6.dp, top = 7.dp, bottom = 7.dp),
                verticalArrangement = Arrangement.Center,
            ) {
                Text(offer.headline, color = VeraTokens.Video.Secondary, fontSize = 12.sp, lineHeight = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(offer.text, color = Color.White, fontSize = 14.sp, lineHeight = 19.sp, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            Box(
                Modifier.size(48.dp).veraPress(0.9f).clip(CircleShape).clickable(enabled = enabled, role = Role.Button) { offer.onDismiss() },
                contentAlignment = Alignment.Center,
            ) {
                Icon(VeraUiIcons.Close, contentDescription = "Not now", tint = VeraTokens.Video.Secondary, modifier = Modifier.size(18.dp))
            }
        }
    }

    /** Redesigned Skip intro / Skip recap / Skip outro / Next episode capsule */
    @Composable
    private fun SkipPillOverlay(sideways: Boolean, modifier: Modifier) {
        val calm = VeraCalm.current()
        val view = LocalView.current
        val current = skipOverlay
        val show = current != null && !locked && page == null && !guide && upNextOverlay == null
        val last = remember { arrayOf<SkipOverlay?>(null) }
        if (current != null) last[0] = current
        val bottomLift by animateDpAsState(
            targetValue = if (shown) 88.dp else if (sideways) 22.dp else 26.dp,
            animationSpec = if (calm) snap() else VeraMotion.fluid(),
            label = "skip lift",
        )
        AnimatedVisibility(
            visible = show,
            modifier = modifier
                .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal))
                .padding(end = if (sideways) 20.dp else 16.dp, bottom = bottomLift),
            enter = if (calm) androidx.compose.animation.EnterTransition.None else fadeIn(tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut)) + slideInHorizontally(tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut)) { it / 4 },
            exit = if (calm) androidx.compose.animation.ExitTransition.None else fadeOut(tween(VeraMotion.Dur.Exit, easing = VeraMotion.Accelerate)) + slideOutHorizontally(tween(VeraMotion.Dur.Exit, easing = VeraMotion.Accelerate)) { it / 4 },
        ) {
            val item = last[0] ?: return@AnimatedVisibility
            val isCredits = item.segment.type == "credits"
            val label = when {
                item.segment.type == "intro" -> "Skip intro"
                item.segment.type == "recap" -> "Skip recap"
                isCredits && item.runsToEnd && hasNextState -> "Next episode"
                else -> "Skip outro"
            }
            val bg = if (isCredits) VeraTokens.LightSurface else VeraTokens.CinemaGlass
            val ink = if (isCredits) VeraTokens.OnLight else Color.White
            val rippleColor = if (isCredits) Color.Black else Color.White
            Row(
                modifier = Modifier
                    .height(42.dp)
                    .veraPress(0.95f)
                    .shadow(8.dp, CircleShape)
                    .clip(CircleShape)
                    .background(bg)
                    .border(1.dp, veraCinemaRimBrush, CircleShape)
                    .clickable(
                        enabled = show,
                        interactionSource = remember { MutableInteractionSource() },
                        indication = androidx.compose.material3.ripple(color = rippleColor),
                    ) {
                        VeraHaptics.tick(view)
                        item.onSkip()
                    }
                    .padding(horizontal = 16.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Icon(VeraUiIcons.SkipNext, contentDescription = null, tint = ink, modifier = Modifier.size(18.dp))
                Text(label, color = ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 0.15.sp, maxLines = 1, softWrap = false)
            }
        }
    }

    /** Redesigned responsive Up next card with animated circular countdown ring */
    @Composable
    private fun UpNextCardOverlay(sideways: Boolean, modifier: Modifier) {
        val calm = VeraCalm.current()
        val view = LocalView.current
        val current = upNextOverlay
        val show = current != null && upNextCanShow
        val last = remember { arrayOf<UpNextOverlay?>(null) }
        if (current != null) last[0] = current
        val item = last[0]
        val total = (item?.totalSeconds ?: 1).coerceAtLeast(1)
        val secondsLeft = item?.secondsLeft ?: 0
        val progress = remember { Animatable(1f) }
        val totalMs = total * 1000
        var sweepGen by remember { mutableIntStateOf(0) }
        val currentFrac = (secondsLeft.toFloat() / total).coerceIn(0f, 1f)
        // Resync on seek-back or drift > 0.5s, and step cleanly in calm mode without breaking continuous sweeps during smooth playback.
        LaunchedEffect(show, secondsLeft, total, calm, actuallyPlaying) {
            if (!show) return@LaunchedEffect
            if (calm || !actuallyPlaying || secondsLeft <= 0) {
                progress.snapTo(currentFrac)
            } else if (kotlin.math.abs(progress.value - currentFrac) > (0.55f / total)) {
                sweepGen++
            }
        }
        LaunchedEffect(show, actuallyPlaying, total, calm, sweepGen) {
            if (!show) {
                progress.snapTo(1f)
                return@LaunchedEffect
            }
            val startFrac = (secondsLeft.toFloat() / total).coerceIn(0f, 1f)
            if (calm || !actuallyPlaying || secondsLeft <= 0) {
                progress.snapTo(startFrac)
                return@LaunchedEffect
            }
            // Single continuous linear sweep gated on exo.isPlaying (pauses during rebuffer, resyncs on seek).
            val remainingMs = (startFrac * totalMs).toInt().coerceAtLeast(100)
            progress.snapTo(startFrac)
            progress.animateTo(0f, tween(remainingMs, easing = LinearEasing))
        }
        AnimatedVisibility(
            visible = show,
            modifier = modifier
                .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal))
                .padding(
                    start = if (sideways) 0.dp else 16.dp,
                    end = if (sideways) 20.dp else 16.dp,
                    bottom = if (sideways) 20.dp else 18.dp,
                ),
            enter = if (calm) androidx.compose.animation.EnterTransition.None else fadeIn(tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut)) + slideInVertically(tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut)) { it / 4 },
            exit = if (calm) androidx.compose.animation.ExitTransition.None else fadeOut(tween(VeraMotion.Dur.Exit, easing = VeraMotion.Accelerate)) + slideOutVertically(tween(VeraMotion.Dur.Exit, easing = VeraMotion.Accelerate)) { it / 4 },
        ) {
            val active = last[0] ?: return@AnimatedVisibility
            val tint = Color(accent)
            Column(
                modifier = (if (sideways) Modifier.widthIn(min = 296.dp, max = 352.dp) else Modifier.fillMaxWidth())
                    .shadow(14.dp, RoundedCornerShape(VeraRadius.Hero))
                    .clip(RoundedCornerShape(VeraRadius.Hero))
                    .background(VeraTokens.CinemaGlass)
                    .border(1.dp, veraCinemaRimBrush, RoundedCornerShape(VeraRadius.Hero))
                    .pointerInput(Unit) { detectTapGestures { } }
                    .padding(14.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(
                        modifier = Modifier
                            .size(width = if (sideways) 112.dp else 100.dp, height = if (sideways) 63.dp else 56.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .background(VeraTokens.Placeholder),
                        contentAlignment = Alignment.Center,
                    ) {
                        if (active.thumbnail.startsWith("https://")) {
                            AsyncImage(
                                model = active.thumbnail,
                                contentDescription = null,
                                contentScale = ContentScale.Crop,
                                modifier = Modifier.fillMaxSize(),
                            )
                        }
                        Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.42f)))
                        Box(Modifier.size(38.dp), contentAlignment = Alignment.Center) {
                            val sweep = progress.value
                            Canvas(Modifier.fillMaxSize()) {
                                val strokePx = 3.dp.toPx()
                                drawCircle(
                                    color = VeraTokens.Video.Track,
                                    style = Stroke(width = strokePx),
                                )
                                drawArc(
                                    color = tint,
                                    startAngle = -90f,
                                    sweepAngle = 360f * sweep,
                                    useCenter = false,
                                    style = Stroke(width = strokePx, cap = StrokeCap.Round),
                                )
                            }
                            Text(
                                active.secondsLeft.coerceAtLeast(0).toString(),
                                color = Color.White,
                                fontSize = 14.sp,
                                fontWeight = FontWeight.Bold,
                            )
                        }
                    }
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                "UP NEXT",
                                color = tint,
                                fontSize = 10.sp,
                                fontWeight = FontWeight.Bold,
                                letterSpacing = 1.sp,
                            )
                            if (!playing) {
                                Text(
                                    " · Paused",
                                    color = VeraTokens.Video.Tertiary,
                                    fontSize = 10.sp,
                                    fontWeight = FontWeight.Medium,
                                )
                            }
                        }
                        Spacer(Modifier.height(3.dp))
                        Text(
                            active.title.ifEmpty { "Next episode" },
                            color = Color.White,
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                            lineHeight = 18.sp,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                Spacer(Modifier.height(12.dp))
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .height(38.dp)
                            .veraPress(0.96f)
                            .clip(RoundedCornerShape(10.dp))
                            .background(VeraTokens.LightSurface)
                            .clickable(
                                enabled = show,
                                interactionSource = remember { MutableInteractionSource() },
                                indication = androidx.compose.material3.ripple(color = Color.Black),
                            ) {
                                VeraHaptics.tick(view)
                                active.onPlay()
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            Icon(VeraUiIcons.Play, contentDescription = null, tint = VeraTokens.OnLight, modifier = Modifier.size(18.dp))
                            Text("Play next", color = VeraTokens.OnLight, fontSize = 13.sp, fontWeight = FontWeight.Bold, maxLines = 1, softWrap = false)
                        }
                    }
                    Box(
                        modifier = Modifier
                            .height(38.dp)
                            .veraPress(0.96f)
                            .clip(RoundedCornerShape(10.dp))
                            .background(VeraTokens.Video.Fill)
                            .clickable(enabled = show) {
                                VeraHaptics.tick(view)
                                active.onDismiss()
                            }
                            .padding(horizontal = 14.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text("Watch credits", color = VeraTokens.Video.Ink, fontSize = 13.sp, fontWeight = FontWeight.Medium, maxLines = 1, softWrap = false)
                    }
                }
            }
        }
    }

    /** The bar: tap or drag; split where the intro, recap and credits are; where a drag lands shows above it */
    @Composable
    private fun SeekBar(duration: Long, sideways: Boolean) {
        @Suppress("UNUSED_EXPRESSION") now // (read here, so this part redraws with the player)
        val calm = com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm.current()
        val view = androidx.compose.ui.platform.LocalView.current
        var dragging by remember { mutableStateOf<Float?>(null) }
        val played = (dragging ?: if (duration > 0) exo.currentPosition.toFloat() / duration else 0f).coerceIn(0f, 1f)
        val buffered = (if (duration > 0) exo.bufferedPosition.toFloat() / duration else 0f).coerceIn(0f, 1f)
        val tint = Color(accent)
        // (it swells as the finger lands, not only once it moves)
        var touched by remember { mutableStateOf(false) }
        val held = touched || dragging != null
        // (both read while drawing: the bar isn't laid out again as it swells)
        val h = animateDpAsState(if (held) 6.dp else 4.dp, if (calm) snap() else VeraMotion.fluid(), label = "seek h")
        val thumb = animateDpAsState(if (held) 20.dp else 14.dp, if (calm) snap() else VeraMotion.dropletDpSpring, label = "seek thumb")
        BoxWithConstraints(
            Modifier.fillMaxWidth().height(26.dp),
            contentAlignment = Alignment.TopStart,
        ) {
            val w = maxWidth
            val gap = 3.dp
            // the line sits near the top of the touch area, close under the time (as YouTube's does)
            val lineY = 9.dp
            // the bar's pieces: 0..1, cut at each part's start and end; cuts closer together than 12dp
            // are one cut (an intro ending a few seconds before a recap starts), so no sliver or hole is left
            val minStep = if (w > 0.dp) 12.dp / w else 0f
            val cuts = mutableListOf(0f)
            if (duration > 0) {
                val partPts = parts.flatMap { p -> listOf((p.start * 1000 / duration).toFloat(), if (p.end < 0) 1f else (p.end * 1000 / duration).toFloat()) }
                val chapterPts = VeraChapters.cutFractions(chapters, duration).toList()
                (partPts + chapterPts)
                    .map { it.coerceIn(0f, 1f) }.sorted().forEach { c -> if (c - cuts.last() >= minStep && 1f - c >= minStep) cuts += c }
            }
            cuts += 1f
            val cutsNow by androidx.compose.runtime.rememberUpdatedState(cuts)
            fun segOf(fraction: Float): Int {
                val cs = cutsNow
                var s = 0
                for (i in 1 until cs.size - 1) if (fraction >= cs[i]) s = i
                return s
            }
            Box(
                Modifier.fillMaxSize()
                    .pointerInput(duration) {
                        detectTapGestures(onPress = { touched = true; try { tryAwaitRelease() } finally { touched = false } }) { o -> if (duration > 0) { exo.veraJump((duration * (o.x / size.width).coerceIn(0f, 1f)).toLong()); now = System.currentTimeMillis(); poke() } }
                    }
                    .pointerInput(duration) {
                        var lastSeg = -1
                        fun over() {
                            dragging = null
                            if (seekDragMs != null) {
                                seekDragMs = null
                                seekPreviews?.onDragEnd()
                            }
                            lastSeg = -1
                        }
                        // (the bar can go away under the finger, for the small window say, and then nobody says the drag ended)
                        try { detectHorizontalDragGestures(
                            onDragStart = { o ->
                                val f = (o.x / size.width).coerceIn(0f, 1f)
                                dragging = f
                                seekPreviews?.onDragStart((duration * f).toLong())
                                seekDragMs = (duration * f).toLong()
                                lastSeg = segOf(f)
                                handler.removeCallbacks(autoHide)
                            },
                            onDragEnd = {
                                dragging?.let { exo.veraJump((duration * it).toLong()) }
                                over()
                                now = System.currentTimeMillis()
                                poke()
                            },
                            onDragCancel = {
                                over()
                                poke()
                            },
                        ) { change, _ ->
                            val f = (change.position.x / size.width).coerceIn(0f, 1f)
                            dragging = f
                            seekPreviews?.onDragMove((duration * f).toLong())
                            seekDragMs = (duration * f).toLong()
                            val seg = segOf(f)
                            if (seg != lastSeg) {
                                lastSeg = seg
                                com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics.tick(view)
                            }
                        } } finally { over() }
                    },
            ) {
                for ((a, b) in cuts.zipWithNext()) {
                    val left = w * a
                    val width = (w * (b - a) - (if (b < 1f) gap else 0.dp)).coerceAtLeast(1.dp)
                    Box(Modifier.offset(x = left, y = lineY - 3.dp).width(width).height(6.dp).graphicsLayer { clip = true; shape = SeekBarPiece(h.value.toPx()) }.background(VeraTokens.Video.Track)) {
                        val fb = ((buffered - a) / (b - a)).coerceIn(0f, 1f)
                        val fp = ((played - a) / (b - a)).coerceIn(0f, 1f)
                        if (fb > 0f) Box(Modifier.fillMaxWidth(fb).fillMaxHeight().background(VeraTokens.Video.Track))
                        if (fp > 0f) Box(Modifier.fillMaxWidth(fp).fillMaxHeight().background(tint))
                    }
                }
                Box(Modifier.offset(x = w * played - 10.dp, y = lineY - 10.dp).size(20.dp).graphicsLayer { scaleX = thumb.value / 20.dp; scaleY = scaleX }.clip(CircleShape).background(tint))
                val curDrag = dragging
                val preview = seekPreview()
                seekPreviews?.let { sp ->
                    // (it fades out with what it showed last)
                    val last = remember {
                        object {
                            var f = 0f
                            var time = ""
                            var part = ""
                            var frame: SeekPreviewFrame = SeekPreviewFrame.None
                        }
                    }
                    if (curDrag != null && preview != SeekPreviewFrame.None) {
                        val dragMs = (duration * curDrag).toLong()
                        last.f = curDrag
                        last.time = clock(dragMs)
                        last.part = partLabel(dragMs / 1000.0, duration / 1000.0, sideways)
                        last.frame = preview
                    }
                    if (!sp.available) last.frame = SeekPreviewFrame.None
                    SeekPreviewCard(
                        frame = last.frame,
                        timeText = last.time,
                        partOrChapter = last.part,
                        containerWidth = w,
                        fraction = last.f,
                        aspect = sp.aspect,
                        sideways = sideways,
                        bottomY = lineY - 24.dp,
                        visible = curDrag != null && preview != SeekPreviewFrame.None,
                    )
                }
                if (curDrag != null && preview == SeekPreviewFrame.None) {
                    val dragMs = (duration * curDrag).toLong()
                    val chTitle = VeraChapters.chapterAt(chapters, dragMs)?.title.orEmpty()
                    if (chTitle.isEmpty()) {
                        Text(
                            clock(dragMs),
                            color = Color.White,
                            fontWeight = FontWeight.Bold,
                            fontSize = 15.sp,
                            modifier = Modifier.offset(x = (w * curDrag - 28.dp).coerceIn(0.dp, w - 64.dp), y = (-30).dp).clip(RoundedCornerShape(6.dp)).background(Color.Black.copy(alpha = 0.7f)).padding(horizontal = 8.dp, vertical = 3.dp),
                        )
                    } else {
                        var pillW by remember { mutableStateOf(96.dp) }
                        val density = LocalDensity.current
                        Text(
                            "${clock(dragMs)} · $chTitle",
                            color = Color.White,
                            fontWeight = FontWeight.Bold,
                            fontSize = 14.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            style = TextStyle(fontFeatureSettings = "tnum"),
                            modifier = Modifier
                                .widthIn(max = (w - 16.dp).coerceAtLeast(64.dp))
                                .onSizeChanged { pillW = with(density) { it.width.toDp() } }
                                .offset(x = (w * curDrag - pillW / 2).coerceIn(0.dp, (w - pillW).coerceAtLeast(0.dp)), y = (-32).dp)
                                .clip(RoundedCornerShape(6.dp))
                                .background(Color.Black.copy(alpha = 0.7f))
                                .padding(horizontal = 8.dp, vertical = 3.dp),
                        )
                    }
                }
            }
        }
    }

    // -----------------------------------------------------------------------------------------------
    // The settings sheet

    @Composable
    private fun Sheet(p: Page) {
        Column(Modifier.fillMaxWidth().padding(bottom = 10.dp)) {
            @Suppress("UNUSED_EXPRESSION") changes
            if (p != Page.Main) Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Row(Modifier.weight(1f).veraPress(0.982f).clickable { page = above(p) }.padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(VeraUiIcons.ArrowBack, contentDescription = "Back", tint = VeraTokens.TextPrimary, modifier = Modifier.size(22.dp))
                    Spacer(Modifier.width(12.dp))
                    Text(titleOf(p), color = VeraTokens.TextPrimary, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                }
                if (p == Page.Subtitles && borrowedSubs?.looking == true) VeraCinemaArc(Modifier.padding(end = 6.dp).semantics { contentDescription = "Looking for more subtitles" }, size = 16.dp, color = VeraTokens.TextSecondary)
                if (p == Page.Subtitles) SubtitleSwitch()
                if (p == Page.Audio && borrowed.looking) VeraCinemaArc(Modifier.padding(end = 18.dp).semantics { contentDescription = "Looking for more languages" }, size = 16.dp, color = VeraTokens.TextSecondary)
            }
            if (p == Page.Audio && borrowed.possible) LaunchedEffect(Unit) { borrowed.look() }
            // (a film can have fifty chapters: the list opens at the one that plays)
            val list = rememberLazyListState(if (p == Page.Chapters) (VeraChapters.indexAt(chapters, exo.currentPosition) - 2).coerceAtLeast(0) else 0)
            LazyColumn(Modifier.fillMaxWidth().weight(1f, fill = false), state = list, contentPadding = PaddingValues(bottom = if (p == Page.Subtitles || p == Page.Audio) 4.dp else 0.dp)) {
                // (a pick, or the player taking it, asks for the rows again: the tick moves to the new choice)
                @Suppress("UNUSED_EXPRESSION") changes
                when (p) {
                    Page.Main -> mainRows()
                    Page.Chapters -> chaptersRows()
                    Page.Subtitles -> subtitleRows(more = false)
                    Page.SubtitlesMore -> subtitleRows(more = true)
                    Page.SubtitleStyle -> subtitleStyleRows()
                    Page.Audio -> audioRows(more = false)
                    Page.AudioMore -> audioRows(more = true)
                    Page.Sound -> soundRows()
                    Page.Speed -> speedRows()
                    Page.Quality -> qualityRows()
                    Page.Picture -> pictureRows()
                    Page.Party -> partyRows()
                    Page.Info -> item { @Suppress("UNUSED_EXPRESSION") now; Text(stats(),color = VeraTokens.TextSecondary, fontSize = 14.sp, lineHeight = 21.sp, modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) }
                }
            }
            if (p == Page.Subtitles) Foot("Size and timing", SIZES.firstOrNull { it.first == sizeFactor }?.second.orEmpty(), Page.SubtitleStyle)
            if (p == Page.Audio || p == Page.AudioMore) BorrowedTiming()
            if (p == Page.Audio) Foot("Sound", sound.mode.label, Page.Sound)
        }
    }

    private fun titleOf(p: Page) = when (p) {
        Page.Main -> ""
        Page.Chapters -> "Chapters"
        Page.Subtitles -> "Subtitles"
        Page.SubtitleStyle -> "Size and timing"
        Page.SubtitlesMore, Page.AudioMore -> "More languages"
        Page.Audio -> "Audio"
        Page.Sound -> "Sound"
        Page.Speed -> "Speed"
        Page.Quality -> "Quality"
        Page.Picture -> "Picture"
        Page.Party -> "Watch party"
        Page.Info -> "Stream info"
    }

    private fun subtitleSummary(): String {
        if (!tracks.subtitlesOn()) return "Off"
        val sel = tracks.subtitleChoices().takeIf { sync.shows != null }?.firstOrNull(::showing) ?: tracks.selectedSubtitle() ?: return "On"
        return (if (tracks.autoSubs) "Auto · " else "") + PlayerTrackController.trackName(sel.lang, sel.label, "On")
    }

    private fun audioSummary(): String {
        val sel = tracks.selectedAudio() ?: return ""
        return listOfNotNull(
            PlayerTrackController.trackName(sel.lang, sel.label, "Audio"),
            PlayerTrackController.channelName(sel.channels),
        ).joinToString(" · ")
    }

    private fun speedText(s: Float) = if (s == 1f) "Normal" else "${if (s % 1f == 0f) s.toInt().toString() else s.toString()}x"

    private fun fitName(mode: Int) = when (mode) {
        AspectRatioFrameLayout.RESIZE_MODE_ZOOM -> "Fill"
        AspectRatioFrameLayout.RESIZE_MODE_FILL -> "Stretch"
        else -> "Fit"
    }

    private fun zoomName(value: String) = when (value) {
        "off" -> "no zoom"
        "auto" -> "no black bars"
        else -> "${((value.toFloatOrNull() ?: 1f) * 100).toInt()}%"
    }

    private fun androidx.compose.foundation.lazy.LazyListScope.mainRows() {
        if (chapters.isNotEmpty()) item { Row1(VeraUiIcons.Chapters, "Chapters", "${chapters.size}") { page = Page.Chapters } }
        item { Row1(VeraUiIcons.Subtitles, "Subtitles", subtitleSummary()) { languages(Page.Subtitles) } }
        item { Row1(VeraUiIcons.AudioTrack, "Audio", listOf(audioSummary(), sound.mode.label.takeIf { it != "Normal" } ?: "").filter { it.isNotEmpty() }.joinToString(" · ")) { languages(Page.Audio) } }
        item { Row1(VeraUiIcons.Speed, "Speed", if (partyCode != null) "Normal" else speedText(exo.playbackParameters.speed)) { page = Page.Speed } }
        if (choices.size > 1) item { Row1(VeraUiIcons.HighQuality, "Quality", choices.firstOrNull { it.current }?.label ?: stream.optString("quality")) { page = Page.Quality } }
        item { Row1(VeraUiIcons.AspectRatio, "Picture", fitName(playerView.resizeMode) + " · " + zoomName(zoom.mode)) { page = Page.Picture } }
        if (partyCode != null) item { Row1(VeraUiIcons.WatchParty, "Watch party", partyCode ?: "") { page = Page.Party } }
        item { Row1(VeraUiIcons.Info, "Stream info", "") { page = Page.Info } }
        if (!Phone.isKidsViewer(activity)) {
            item { Row1(VeraUiIcons.OpenInNew, "Play in another app", "", arrow = false) { page = null; onExternal() } }
        }
    }

    /** The one on screen: Vera may show another file than the player reads */
    private fun showing(c: SubtitleChoice): Boolean = sync.shows(c.id) ?: c.isSelected

    private fun pickSubtitle(c: SubtitleChoice, isAutoPick: Boolean) {
        // (on its way: another tap doesn't begin it anew)
        if (c.url != null && c.url == borrowedSubs?.getting) return
        sync.pick(c.id)
        tracks.pickSubtitle(c, isAutoPick)
    }

    // Subtitles and Audio: one row a language, whatever file or copy it's from (VeraLanguageMenu)

    private fun subtitleLanguages(): List<MenuLanguage<SubtitleChoice>> {
        val activeSub = borrowed.activeSubtitleKey
        val visible = if (activeSub == null) tracks.subtitleChoices()
        else tracks.subtitleChoices().filterNot { c ->
            val same = borrowedSubs?.matchesTrack(c.url, activeSub.first, activeSub.second) == true
            com.notdxbi.dxbi.tv.playback.BorrowRules.hideCopyRow(slotActive = true, sameCopy = same, sameTrack = same, rowSelected = c.isSelected)
        }
        return VeraLanguageMenu.subtitles(
            visible,
            subtitleMenu.wanted,
            dubLanguage = tracks.dubLanguage(),
            // (what comes in while a language's versions are open goes under them, not under the finger)
            rank = { c, dub ->
                com.notdxbi.dxbi.tv.playback.BorrowSubtitleRules.phoneMenuRank(
                    c,
                    sameLength = c.late?.sameLength == true,
                    dub = dub,
                    cameLate = c.url != null && c.url in cameLate,
                )
            },
        )
    }

    /** The version at the top of the menu: the viewer's first language, at its best */
    private fun firstSubtitle(all: List<MenuLanguage<SubtitleChoice>>) =
        subtitleMenu.apply { look(all, null) }.main(all).firstOrNull()?.versions?.first()?.of

    // (a borrowed one that was lost stays in the player's list until the video is made anew)
    private fun audioLanguages() =
        VeraLanguageMenu.audio(tracks.audioOptions().filter { it.id != BorrowTrack.ID || borrowed.has != null }, BorrowTrack.ID, if (borrowed.possible) borrowed.others() else emptyList(), audioMenu.wanted)

    private fun plays(v: AudioVersion) = v is AudioVersion.Track && v.option.isSelected

    private fun pickAudio(v: AudioVersion) {
        when (v) {
            is AudioVersion.Track -> {
                if (v.borrowed) return borrowed.pickAgain { tracks.pickAudio(v.option) }
                borrowed.pickOwn()
                tracks.pickAudio(v.option)
            }
            is AudioVersion.Elsewhere -> borrowed.pick(v.language)
        }
    }

    private fun androidx.compose.foundation.lazy.LazyListScope.subtitleRows(more: Boolean) {
        val all = subtitleLanguages()
        val first = firstSubtitle(all)
        val on = tracks.subtitlesOn()
        if (all.isEmpty()) item { Text(if (borrowedSubs?.looking == true) "Looking for subtitles…" else "No subtitles found", color = VeraTokens.TextSecondary, fontSize = 14.sp, modifier = Modifier.padding(horizontal = 18.dp, vertical = 8.dp)) }
        languageRows(
            all, subtitleMenu, more, Page.SubtitlesMore,
            // (what a jump back shows wasn't picked, so it still can be)
            plays = { on && !tracks.replayingSubtitles && showing(it) },
            enabled = { true },
            getting = false,
            status = { c ->
                val u = c.url ?: return@languageRows null
                when {
                    borrowedSubs?.getting == u -> VersionStatus.GETTING
                    borrowedSubs != null && u in borrowedSubs.failed -> VersionStatus.FAILED
                    else -> null
                }
            },
            counts = { com.notdxbi.dxbi.tv.playback.BorrowSubtitleRules.tapCounts(android.os.SystemClock.uptimeMillis(), subtitleRowsMovedAt) },
        ) { c -> pickSubtitle(c, isAutoPick = c === first) }
    }

    private fun androidx.compose.foundation.lazy.LazyListScope.audioRows(more: Boolean) {
        val all = audioLanguages()
        if (all.isEmpty()) item { Text("No other audio", color = VeraTokens.TextSecondary, fontSize = 14.sp, modifier = Modifier.padding(horizontal = 18.dp, vertical = 8.dp)) }
        languageRows(
            all, audioMenu, more, Page.AudioMore,
            plays = ::plays,
            enabled = { it !is AudioVersion.Track || it.option.isSupported },
            // (the one that plays can be tapped to keep it, also while another is listened to)
            getting = borrowed.getting != null || borrowed.syncing != null,
            status = {
                when (if (it is AudioVersion.Track && it.borrowed) borrowed.has else (it as? AudioVersion.Elsewhere)?.language) {
                    null -> null
                    borrowed.getting -> VersionStatus.GETTING
                    borrowed.syncing -> VersionStatus.SYNCING
                    borrowed.offer?.language -> if (borrowed.offer?.anyway == true) VersionStatus.UNSURE else VersionStatus.OFFER
                    in borrowed.unfit -> VersionStatus.UNFIT
                    in borrowed.failed -> VersionStatus.FAILED
                    else -> null
                }
            },
        ) { v -> pickAudio(v) }
        // (last: that's where they come, so no row moves when it's gone. While it looks, the arc at the top says so.)
        val note = if (more || borrowed.looking) "" else borrowed.note()
        if (note.isNotEmpty()) item(key = "other copies") {
            Text(note, color = VeraTokens.TextTertiary, fontSize = 12.sp, modifier = Modifier.padding(start = 48.dp, end = 18.dp, top = 6.dp, bottom = 10.dp))
        }
    }

    /** A page of languages: the menu's own, or with [more] those under More languages. [menu] and [openLanguage] are the
     *  same on both, so going from one to the other changes nothing the viewer did. [counts]: false while rows are moving. */
    private fun <T> androidx.compose.foundation.lazy.LazyListScope.languageRows(
        all: List<MenuLanguage<T>>, menu: LanguageMenu, more: Boolean, morePage: Page,
        plays: (T) -> Boolean, enabled: (T) -> Boolean, getting: Boolean, status: (T) -> VersionStatus?,
        counts: () -> Boolean = { true }, pick: (T) -> Unit,
    ) {
        val playing = all.firstOrNull { l -> l.versions.any { plays(it.of) } }?.key
        menu.look(all, playing)
        items(if (more) menu.more(all) else menu.main(all), key = { it.key }) { language ->
            val on = language.key == playing
            val best = VeraLanguageMenu.best(language.versions) { status(it).let { s -> s == VersionStatus.FAILED || s == VersionStatus.UNFIT } }
            val can = enabled(best)
            LanguageRow(
                language, on, open = openLanguage == language.key, enabled = can,
                status = language.versions.mapNotNull { status(it.of) }.let { said -> VersionStatus.GETTING.takeIf { it in said } ?: VersionStatus.SYNCING.takeIf { it in said } ?: VersionStatus.OFFER.takeIf { it in said } ?: VersionStatus.UNSURE.takeIf { it in said } ?: VersionStatus.UNFIT.takeIf { it in said && !on } ?: VersionStatus.FAILED.takeIf { it in said && !on } },
                plays = plays, versionEnabled = enabled, versionStatus = status,
                onVersion = { v -> if (counts() && (!plays(v) || getting)) pick(v) },
            ) {
                if (counts()) when (VeraLanguageMenu.tap(on, getting, language.versions.size)) {
                    VeraLanguageMenu.Tap.PLAY -> { openLanguage = null; menu.look(all, language.key); pick(best) }
                    VeraLanguageMenu.Tap.KEEP -> language.versions.first { plays(it.of) }.let { pick(it.of) }
                    VeraLanguageMenu.Tap.VERSIONS -> openLanguage = if (openLanguage == language.key) null else language.key
                    VeraLanguageMenu.Tap.NOTHING -> Unit
                }
            }
        }
        val under = menu.more(all).size
        if (!more && under > 0) item(key = "more languages") {
            Row(Modifier.fillMaxWidth().heightIn(min = 44.dp).veraPress(0.982f).clickable { if (counts()) { menu.sort(all); page = morePage } }.padding(start = 48.dp, end = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("More languages", color = VeraTokens.TextPrimary, fontSize = 14.sp, modifier = Modifier.weight(1f))
                Text("$under", color = VeraTokens.TextSecondary, fontSize = 13.sp)
                Icon(VeraUiIcons.ChevronRight, contentDescription = null, tint = VeraTokens.TextTertiary, modifier = Modifier.size(20.dp))
            }
        }
    }

    private enum class VersionStatus { GETTING, SYNCING, OFFER, UNSURE, UNFIT, FAILED }

    /** A language: the tick when it plays, then how many versions it has, which open under it */
    @Composable
    private fun <T> LanguageRow(
        language: MenuLanguage<T>, on: Boolean, open: Boolean, enabled: Boolean, status: VersionStatus?,
        plays: (T) -> Boolean, versionEnabled: (T) -> Boolean, versionStatus: (T) -> VersionStatus?, onVersion: (T) -> Unit, onClick: () -> Unit,
    ) {
        val calm = VeraCalm.current()
        val count = language.versions.size
        val turn by animateFloatAsState(if (open) 180f else 0f, if (calm) snap() else tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut), label = "versions arrow")
        Column(Modifier.fillMaxWidth()) {
            Row(
                Modifier.fillMaxWidth().heightIn(min = 44.dp).veraPress(0.982f, enabled = enabled).clickable(enabled = enabled) { onClick(); picked() }
                    .semantics { selected = on; if (on && count > 1) stateDescription = if (open) "Versions shown" else "$count versions" }
                    .padding(start = 14.dp, end = 16.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Tick(on, Modifier.width(34.dp))
                Text(language.name, color = if (enabled) VeraTokens.TextPrimary else VeraTokens.TextTertiary, fontSize = 14.sp, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f).padding(end = 10.dp))
                when {
                    status != null -> Status(status)
                    !enabled -> Text("Can't play here", color = VeraTokens.TextTertiary, fontSize = 13.sp)
                    (on || open) && count > 1 -> Row(Modifier.clearAndSetSemantics {}, verticalAlignment = Alignment.CenterVertically) {
                        Text("$count", color = VeraTokens.TextSecondary, fontSize = 13.sp, modifier = Modifier.padding(end = 3.dp))
                        Icon(VeraUiIcons.ChevronDown, contentDescription = null, tint = VeraTokens.TextSecondary, modifier = Modifier.size(18.dp).graphicsLayer { rotationZ = turn })
                    }
                }
            }
            AnimatedVisibility(
                open,
                enter = if (calm) androidx.compose.animation.EnterTransition.None else expandVertically(VeraMotion.fluid()) + fadeIn(tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut)),
                exit = if (calm) androidx.compose.animation.ExitTransition.None else shrinkVertically(tween(VeraMotion.Dur.Exit, easing = VeraMotion.EaseOut)) + fadeOut(tween(VeraMotion.Dur.Exit, easing = VeraMotion.Accelerate)),
            ) {
                Column {
                    for (v in language.versions) {
                        val chosen = plays(v.of)
                        val can = versionEnabled(v.of)
                        Row(
                            Modifier.fillMaxWidth().heightIn(min = 40.dp).veraPress(0.982f, enabled = can).clickable(enabled = can) { onVersion(v.of); picked() }
                                .semantics { selected = chosen }.padding(start = 48.dp, end = 16.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                buildAnnotatedString {
                                    append(v.title)
                                    if (v.detail.isNotEmpty()) withStyle(SpanStyle(color = VeraTokens.TextTertiary, fontSize = 12.sp, fontWeight = FontWeight.Normal)) { append(" · " + v.detail) }
                                },
                                color = if (!can) VeraTokens.TextTertiary else if (chosen) VeraTokens.TextPrimary else VeraTokens.TextSecondary, fontSize = 13.sp,
                                fontWeight = if (chosen) FontWeight.SemiBold else FontWeight.Normal, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f).padding(end = 10.dp),
                            )
                            versionStatus(v.of)?.let { Status(it) } ?: Tick(chosen)
                        }
                    }
                }
            }
        }
    }

    @Composable
    private fun Status(status: VersionStatus) = when (status) {
        VersionStatus.GETTING -> VeraCinemaArc(Modifier.semantics { contentDescription = "Getting it" }, size = 16.dp, color = VeraTokens.TextPrimary)
        VersionStatus.OFFER -> Text("In another stream · Switch", color = VeraTokens.TextPrimary, fontSize = 13.sp)
        VersionStatus.SYNCING -> Text("Syncing… · Play anyway", color = VeraTokens.TextPrimary, fontSize = 13.sp)
        VersionStatus.UNSURE -> Text("Couldn't sync · Play anyway", color = VeraTokens.TextPrimary, fontSize = 13.sp)
        VersionStatus.UNFIT -> Text("Doesn't match this video", color = VeraTokens.TextTertiary, fontSize = 13.sp)
        VersionStatus.FAILED -> Text("Couldn't get it", color = VeraTokens.TextTertiary, fontSize = 13.sp)
    }

    /** Subtitles on or off, next to the page's name */
    @Composable
    private fun SubtitleSwitch() {
        // (nothing it's given changes with the subtitles, so it has to ask for itself)
        @Suppress("UNUSED_EXPRESSION") changes
        val none = tracks.subtitleChoices().isEmpty()
        VeraSwitch(tracks.subtitlesOn(), {
            openLanguage = null
            // (none in the viewer's languages: on is on, so the first on the menu)
            if (tracks.toggleSubtitles() == PlayerTrackController.ToggleSubtitleResult.NONE_AVAILABLE) firstSubtitle(subtitleLanguages())?.let { pickSubtitle(it, isAutoPick = false) }
            picked()
        }, Modifier.padding(end = 10.dp).semantics { contentDescription = "Subtitles" }, enabled = !none)
    }

    /** Size and timing: the size, whether they sync themselves, and − and + */
    @kotlin.OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
    private fun androidx.compose.foundation.lazy.LazyListScope.subtitleStyleRows() {
        val on = tracks.subtitlesOn()
        item {
            Setting("Size") {
                Segments(SIZES, sizeFactor) { f -> sizeFactor = f; prefs.subtitleSize = f; applySize() }
            }
        }
        if (on && sync.possible) item { AutoSync() }
        if (on) item {
            // (Vera can move them at any moment)
            @Suppress("UNUSED_EXPRESSION") now
            val delay = sync.shift(0)
            Setting("Timing") {
                // (with the largest text Reset goes under it)
                FlowRow(verticalArrangement = Arrangement.Center) {
                    Stepper("%+.2f s".format(delay / 1000f), { sync.shift(-250) }) { sync.shift(+250) }
                    if (if (sync.on && sync.possible) sync.says == SyncSays.HELD else delay != 0L) Text("Reset", color = VeraTokens.TextSecondary, fontSize = 13.sp, maxLines = 1, softWrap = false, modifier = Modifier.align(Alignment.CenterVertically).padding(start = 10.dp).veraPress(0.95f).clip(CircleShape).clickable { sync.again(); picked() }.padding(horizontal = 8.dp, vertical = 6.dp))
                }
            }
        }
    }

    /** − and + for sound from another copy, while that plays: under the languages, where it was chosen */
    @kotlin.OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
    @Composable
    private fun BorrowedTiming() {
        @Suppress("UNUSED_EXPRESSION") changes
        if (borrowed.has == null || tracks.audioOptions().none { it.id == BorrowTrack.ID && it.isSelected }) return
        val timing = borrowed.timing
        Box(Modifier.fillMaxWidth().height(1.dp).background(VeraTokens.Divider))
        Setting("Timing") {
            FlowRow(verticalArrangement = Arrangement.Center) {
                Stepper("%+.2f s".format(timing.laterMs / 1000f), { timing.shift(-BorrowTiming.STEP_MS) }, said = Said("Sound earlier", "Sound later", BorrowTiming.said(timing.laterMs)), onHeld = { timing.shift(it * BorrowTiming.STEP_MS) }) { timing.shift(BorrowTiming.STEP_MS) }
                if (timing.laterMs != 0L) Text("Reset", color = VeraTokens.TextSecondary, fontSize = 13.sp, maxLines = 1, softWrap = false, modifier = Modifier.align(Alignment.CenterVertically).padding(start = 10.dp).veraPress(0.95f).clip(CircleShape).clickable(onClickLabel = "Sound as the file has it", role = Role.Button) { timing.reset(); picked() }.padding(horizontal = 8.dp, vertical = 6.dp))
            }
        }
        val sync = borrowed.sync
        if (sync != com.notdxbi.dxbi.tv.playback.BorrowSync.NONE) Row(Modifier.fillMaxWidth().padding(start = 18.dp, end = 14.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(
                when (sync) {
                    com.notdxbi.dxbi.tv.playback.BorrowSync.SYNCING -> "Syncing…"
                    com.notdxbi.dxbi.tv.playback.BorrowSync.SYNCED -> "In sync"
                    else -> "Couldn't sync"
                },
                color = VeraTokens.TextTertiary, fontSize = 12.sp, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            )
            if (borrowed.canSyncAgain) Text("Try again", color = VeraTokens.TextPrimary, fontSize = 12.sp, modifier = Modifier.padding(start = 6.dp).veraPress(0.95f).clip(CircleShape).clickable(role = Role.Button) { borrowed.syncAgain(); picked() }.padding(horizontal = 8.dp, vertical = 6.dp))
        }
    }

    private fun androidx.compose.foundation.lazy.LazyListScope.soundRows() {
        val about = mapOf("Normal" to "As it was mixed", "Dialogue boost" to "Voices louder and clearer, deep bass down", "Night mode" to "Loud parts quieter, quiet talking louder: for low volume")
        items(SoundMode.MODES) { mode ->
            Pick(null, mode.label, about[mode.label] ?: "", sound.mode === mode) { sound.mode = mode; prefs.sound = mode.label }
        }
        item { Text("Sound sent to an AV receiver as Dolby or DTS is the receiver's to change.", color = VeraTokens.TextTertiary, fontSize = 12.sp, modifier = Modifier.padding(horizontal = 20.dp, vertical = 10.dp)) }
    }

    /** What isn't a language, on a row of its own that stays at the sheet's end while the languages scroll */
    @Composable
    private fun Foot(label: String, value: String, to: Page) {
        Box(Modifier.fillMaxWidth().height(1.dp).background(VeraTokens.Divider))
        Row(Modifier.fillMaxWidth().heightIn(min = 46.dp).veraPress(0.982f).clickable { page = to }.padding(start = 18.dp, end = 14.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(label, color = VeraTokens.TextPrimary, fontSize = 14.sp, modifier = Modifier.weight(1f))
            Text(value, color = VeraTokens.TextSecondary, fontSize = 13.sp)
            Icon(VeraUiIcons.ChevronRight, contentDescription = null, tint = VeraTokens.TextTertiary, modifier = Modifier.size(20.dp))
        }
    }

    private fun androidx.compose.foundation.lazy.LazyListScope.chaptersRows() {
        val active = VeraChapters.indexAt(chapters, exo.currentPosition)
        items(chapters.size, key = { "ch-${chapters[it].startMs}" }) { i ->
            val ch = chapters[i]
            Pick(null, VeraChapters.displayTitle(ch, i), clock(ch.startMs), i == active) {
                exo.veraJump(ch.startMs, VeraSeekMode.PART_MS)
                page = null
                now = System.currentTimeMillis()
                poke()
            }
        }
    }

    private fun androidx.compose.foundation.lazy.LazyListScope.speedRows() {
        if (partyCode != null) {
            item { Pick(null, "Normal", "", true) {} }
            item { Text(VeraPlaySpeed.PARTY_NOTE, color = VeraTokens.TextTertiary, fontSize = 12.sp, modifier = Modifier.padding(horizontal = 20.dp, vertical = 10.dp)) }
            return
        }
        items(listOf(0.5f, 0.75f, 1f, 1.25f, 1.5f, 1.75f, 2f)) { s ->
            Pick(null, speedText(s), "", exo.playbackParameters.speed == s) { speed.pick(s) }
        }
        item { Text("Hold the video for 2x while you hold (if it's on in Settings → Player).", color = VeraTokens.TextTertiary, fontSize = 12.sp, modifier = Modifier.padding(horizontal = 20.dp, vertical = 10.dp)) }
    }

    private fun androidx.compose.foundation.lazy.LazyListScope.qualityRows() {
        items(choices) { c ->
            Pick(null, c.label, c.detail, c.current) {
                page = null
                if (c.current) return@Pick
                PlaybackBus.veraSwitch = c.link
                flash("Switching to ${c.label}…", 3000)
                leave(false)
            }
        }
        item { Text("Another stream starts from this same moment.", color = VeraTokens.TextTertiary, fontSize = 12.sp, modifier = Modifier.padding(horizontal = 20.dp, vertical = 10.dp)) }
    }

    private fun androidx.compose.foundation.lazy.LazyListScope.pictureRows() {
        item { Heading("Fit") }
        items(listOf(AspectRatioFrameLayout.RESIZE_MODE_FIT to "The whole picture", AspectRatioFrameLayout.RESIZE_MODE_ZOOM to "Fill the screen", AspectRatioFrameLayout.RESIZE_MODE_FILL to "Stretch to the screen")) { (mode, about) ->
            Pick(null, fitName(mode), about, playerView.resizeMode == mode) { playerView.resizeMode = mode; prefs.fit = mode }
        }
        item { Heading("Zoom") }
        val zooms = listOfNotNull("off" to "Off", ("auto" to "Remove black bars").takeIf { zoom.canMeasure }, "1.1" to "110%", "1.25" to "125%", "1.33" to "133%")
        items(zooms) { (value, name) ->
            Pick(null, name, "", zoom.mode == value) { zoom.set(value); prefs.zoom = value }
        }
    }

    private fun androidx.compose.foundation.lazy.LazyListScope.partyRows() {
        val code = partyCode ?: return
        item { Text("Code $code · " + (if (partyPeople.isEmpty()) "waiting for friends" else "with " + partyPeople.joinToString(", ")), color = VeraTokens.TextSecondary, modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) }
        item { Pick(null, "Leave the party", "", false) { leaveParty(); page = null } }
    }

    // -----------------------------------------------------------------------------------------------
    // Pieces

    @Composable
    private fun Button(icon: ImageVector, label: String, size: Dp = 44.dp, onClick: () -> Unit) {
        Box(Modifier.size(size + 4.dp).veraPress(0.9f).clip(CircleShape).clickable(onClick = onClick), contentAlignment = Alignment.Center) {
            Icon(icon, contentDescription = label, tint = Color.White, modifier = Modifier.size(size * 0.6f))
        }
    }

    /** Vera (REV 129): a bottom-bar icon: 48 dp to tap, a 24 dp icon */
    @Composable
    private fun BarIcon(icon: ImageVector, label: String, onClick: () -> Unit) {
        Box(Modifier.size(48.dp).veraPress(0.9f).clip(CircleShape).clickable(role = Role.Button, onClick = onClick), contentAlignment = Alignment.Center) {
            Icon(icon, contentDescription = label, tint = Color.White, modifier = Modifier.size(24.dp))
        }
    }

    @Composable
    private fun Row1(icon: ImageVector, label: String, value: String, arrow: Boolean = true, onClick: () -> Unit) {
        Row(Modifier.fillMaxWidth().veraPress(0.982f).clickable { onClick(); picked() }.padding(horizontal = 18.dp, vertical = 9.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(icon, contentDescription = null, tint = VeraTokens.TextPrimary, modifier = Modifier.size(20.dp))
            Spacer(Modifier.width(14.dp))
            Text(label, color = VeraTokens.TextPrimary, fontSize = 14.sp, maxLines = 1, softWrap = false, modifier = Modifier.padding(end = 12.dp))
            Spacer(Modifier.weight(1f))
            if (value.isNotEmpty()) Text(value, color = VeraTokens.TextSecondary, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 220.dp))
            if (arrow) Icon(VeraUiIcons.ChevronRight, contentDescription = null, tint = VeraTokens.TextTertiary, modifier = Modifier.size(20.dp))
        }
    }

    @Composable
    private fun Tick(on: Boolean, modifier: Modifier = Modifier) = Box(modifier, contentAlignment = Alignment.CenterStart) {
        // (the tick fades and grows in, so a pick shows it landed)
        AnimatedVisibility(visible = on, enter = fadeIn(tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut)) + scaleIn(VeraMotion.fluid(), initialScale = 0.72f), exit = fadeOut(tween(VeraMotion.Dur.Press, easing = VeraMotion.Accelerate))) {
            Icon(VeraUiIcons.Check, contentDescription = "Chosen", tint = VeraTokens.TextPrimary, modifier = Modifier.size(20.dp))
        }
    }

    /** A choice: the tick on the left when it's the one (as YouTube's menus), its name (and a tag, such as
     * "Best match"), what it is under it */
    @Composable
    private fun Pick(tag: String?, label: String, detail: String, on: Boolean, enabled: Boolean = true, onClick: () -> Unit) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 42.dp)
                .veraPress(0.982f, enabled = enabled).clickable(enabled = enabled) { onClick(); picked() }.padding(start = 14.dp, end = 18.dp, top = 5.dp, bottom = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Tick(on, Modifier.width(34.dp))
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(label, color = if (!enabled) VeraTokens.TextTertiary else VeraTokens.TextPrimary, fontSize = 14.sp, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                    if (tag != null) Text(tag.uppercase(), color = Color(accent), fontSize = 9.sp, fontWeight = FontWeight.Bold, letterSpacing = 0.6.sp,
                        modifier = Modifier.padding(start = 8.dp).border(1.dp, Color(accent).copy(alpha = 0.7f), RoundedCornerShape(4.dp)).padding(horizontal = 5.dp, vertical = 1.dp))
                }
                if (detail.isNotEmpty()) Text(detail, color = VeraTokens.TextSecondary, fontSize = 12.sp, maxLines = if (LocalDensity.current.fontScale > 1f) 3 else 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }

    /** A setting on one line: its name, then its control */
    @Composable
    private fun Setting(name: String, content: @Composable () -> Unit) {
        Row(Modifier.fillMaxWidth().heightIn(min = 42.dp).padding(start = 18.dp, end = 14.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(name, color = VeraTokens.TextPrimary, fontSize = 14.sp, modifier = Modifier.width(70.dp * LocalDensity.current.fontScale.coerceIn(1f, 1.3f)))
            content()
        }
    }

    /** Whether subtitles sync themselves, and how that goes */
    @Composable
    private fun AutoSync() {
        val view = LocalView.current
        Row(
            Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(sync.on, role = Role.Switch) { VeraHaptics.tick(view); sync.turn(it); picked() }.padding(horizontal = 18.dp, vertical = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f).padding(end = 12.dp)) {
                Text("Auto-sync", color = VeraTokens.TextPrimary, fontSize = 14.sp)
                Text(sync.says.words, color = VeraTokens.TextSecondary, fontSize = 12.sp, lineHeight = 16.sp)
            }
            VeraSwitch(sync.on, modifier = Modifier.clearAndSetSemantics {})
        }
    }

    /** Choices side by side in one rounded box, the one chosen filled */
    @Composable
    private fun <T> Segments(options: List<Pair<T, String>>, chosen: T, onPick: (T) -> Unit) {
        val calm = VeraCalm.current()
        val view = LocalView.current
        // (the fill slides to the new choice like a drop, rather than one going out and another coming on)
        val at by animateFloatAsState(options.indexOfFirst { it.first == chosen }.coerceAtLeast(0).toFloat(), if (calm) snap() else VeraMotion.fluid(), label = "segment")
        // (46 dp a choice, less each when the line is short: the fill's width and the choices' come from the same
        // share, or on a narrow sideways sheet the fill sat under the wrong one)
        Row(
            Modifier.widthIn(max = 46.dp * options.size).fillMaxWidth().height(32.dp).clip(CircleShape).border(1.dp, VeraTokens.BorderStrong, CircleShape).drawBehind {
                val w = size.width / options.size
                val x = (at * w).coerceIn(0f, size.width - w)
                drawRoundRect(VeraTokens.LightSurface, Offset(if (layoutDirection == LayoutDirection.Rtl) size.width - w - x else x, 0f), Size(w, size.height), CornerRadius(size.height / 2f))
            },
        ) {
            for ((value, name) in options) {
                val on = value == chosen
                val ink by animateColorAsState(if (on) VeraTokens.OnLight else VeraTokens.TextPrimary, if (calm) snap() else VeraMotion.liquidColorSpec, label = "segment ink")
                Box(Modifier.weight(1f).fillMaxHeight().veraPress(0.95f).clip(CircleShape).clickable { VeraHaptics.tick(view); onPick(value); picked() }, contentAlignment = Alignment.Center) {
                    Text(name, color = ink, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }
    }

    /** What TalkBack says for −, + and the value */
    private class Said(val less: String, val more: String, val value: String)

    /** − value + */
    @Composable
    private fun Stepper(value: String, onLess: () -> Unit, said: Said? = null, onHeld: ((Int) -> Unit)? = null, onMore: () -> Unit) {
        fun Modifier.says(what: String?) = if (what == null) this else clearAndSetSemantics { contentDescription = what; role = Role.Button }
        Row(Modifier.height(32.dp).clip(CircleShape).border(1.dp, VeraTokens.BorderStrong, CircleShape), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.width(40.dp).fillMaxHeight().veraPress(0.95f).steps(-1, onHeld, onLess), contentAlignment = Alignment.Center) { Text("−", color = VeraTokens.TextPrimary, fontSize = 17.sp, modifier = Modifier.says(said?.less)) }
            Text(value, color = VeraTokens.TextPrimary, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, textAlign = androidx.compose.ui.text.style.TextAlign.Center, maxLines = 1, softWrap = false, modifier = Modifier.widthIn(min = 64.dp).then(if (said == null) Modifier else Modifier.clearAndSetSemantics { contentDescription = said.value; liveRegion = LiveRegionMode.Polite }))
            Box(Modifier.width(40.dp).fillMaxHeight().veraPress(0.95f).steps(1, onHeld, onMore), contentAlignment = Alignment.Center) { Text("+", color = VeraTokens.TextPrimary, fontSize = 17.sp, modifier = Modifier.says(said?.more)) }
        }
    }

    /** A tap is one step. Held, with [onHeld], it goes on by itself, and after a moment ten steps at a time ([way]: -1 or 1). */
    @Composable
    private fun Modifier.steps(way: Int, onHeld: ((Int) -> Unit)?, onTap: () -> Unit): Modifier {
        if (onHeld == null) return clickable { onTap(); picked() }
        val source = remember { androidx.compose.foundation.interaction.MutableInteractionSource() }
        val pressed by source.collectIsPressedAsState()
        val step by rememberUpdatedState(onHeld)
        val held = remember { booleanArrayOf(false) }
        LaunchedEffect(pressed) {
            if (!pressed) return@LaunchedEffect
            held[0] = false
            kotlinx.coroutines.delay(450)
            held[0] = true
            var n = 0
            while (true) {
                step(if (n++ < 8) way else way * 10)
                picked()
                kotlinx.coroutines.delay(110)
            }
        }
        return clickable(source, androidx.compose.foundation.LocalIndication.current) { if (!held[0]) { onTap(); picked() }; held[0] = false }
    }

    @Composable
    private fun Heading(text: String) =
        Text(text.uppercase(), color = VeraTokens.TextTertiary, fontSize = 11.sp, fontWeight = FontWeight.Bold, letterSpacing = 0.8.sp, modifier = Modifier.padding(start = 18.dp, top = 10.dp, bottom = 4.dp))

    private fun endsAt(): String {
        val format = android.text.format.DateFormat.getTimeFormat(activity)
        val left = if (exo.duration > 0) ((exo.duration - exo.currentPosition) / exo.playbackParameters.speed).toLong() else 0L
        return "ends " + format.format(System.currentTimeMillis() + left)
    }

    private fun stats(): String {
        val v = exo.videoFormat
        val a = exo.audioFormat
        fun codec(mime: String?) = mime?.substringAfter('/')?.removePrefix("x-")?.uppercase() ?: "—"
        return listOfNotNull(
            stream.optString("quality").takeIf { it.isNotEmpty() },
            stream.optString("provider").takeIf { it.isNotEmpty() },
            v?.let { "${it.width} × ${it.height} · ${codec(it.sampleMimeType)}" + (it.frameRate.takeIf { r -> r > 0 }?.let { r -> " · %.0f fps".format(r) } ?: "") },
            a?.let { codec(it.sampleMimeType) + (PlayerTrackController.channelName(it.channelCount)?.let { c -> " · $c" } ?: "") },
            v?.bitrate?.takeIf { it > 0 }?.let { "%.1f Mbps".format(it / 1_000_000f) },
            "%.0f s buffered".format(exo.totalBufferedDuration / 1000f),
        ).joinToString("\n")
    }

    private fun clock(ms: Long): String {
        val s = ms.coerceAtLeast(0) / 1000
        return if (s >= 3600) "%d:%02d:%02d".format(s / 3600, s / 60 % 60, s % 60) else "%d:%02d".format(s / 60, s % 60)
    }
}

/** The sizes subtitles come in, against the one in Settings */
private val SIZES = listOf(0.8f to "S", 1f to "M", 1.3f to "L", 1.6f to "XL")
private val PLAYER_EPISODE_RE = Regex("^S(\\d+) E(\\d+)(?: · (.+))?$")
private val SKIP_PART_TYPES = setOf("intro", "recap", "credits")

/** A piece of the seek bar, [h] high in the middle of its place, round at both ends */
private class SeekBarPiece(private val h: Float) : androidx.compose.ui.graphics.Shape {
    override fun createOutline(size: Size, layoutDirection: androidx.compose.ui.unit.LayoutDirection, density: androidx.compose.ui.unit.Density): androidx.compose.ui.graphics.Outline =
        androidx.compose.ui.graphics.Outline.Rounded(
            androidx.compose.ui.geometry.RoundRect(0f, (size.height - h) / 2f, size.width, (size.height + h) / 2f, CornerRadius(h / 2f)),
        )
}
