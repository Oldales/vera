package com.notdxbi.dxbi.tv.phone.ui.shared

import android.os.Build
import android.os.SystemClock
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import com.notdxbi.dxbi.tv.PlaybackBus
import com.notdxbi.dxbi.tv.phone.ui.VeraHeading
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow

/**
 * Vera: the unified Projection Darkroom pre-video curtain shared between Play tap ([VeraStartingScreen])
 * and [PhoneControls]' pre-first-frame player handoff. Carries one identical backdrop, aperture, arc,
 * typography, accessible on-screen Back button, and single 40s timeout clock all the way to ExoPlayer's
 * first decoded video frame.
 */
object VeraStarting {
    const val TIMEOUT_MS = 40_000L

    /** What's said under the title; null: curtain not shown */
    val text = MutableStateFlow<String?>(null)

    /** Optional title name carried from Detail / Continue Watching for spatial continuity */
    val title = MutableStateFlow<String?>(null)

    /** Optional blurred ambient backdrop URL carried from Detail / Continue Watching */
    val backdrop = MutableStateFlow<String?>(null)

    /** True when the 40s wait expired so the user gets clear recovery copy + actions instead of a silent drop */
    val timedOut = MutableStateFlow(false)

    /** True when dismissed cleanly by the player taking over (no fade over the page underneath) */
    val snapped = MutableStateFlow(false)

    /** True when opened from a black player fallback (no fade-in revealing the page underneath) */
    val instantEnter = MutableStateFlow(false)

    /** The ticket tapped in the stream list, on its way here ([VeraTicketFlight]); null when nothing was picked from a list */
    val ticket = MutableStateFlow<VeraTicketFlight?>(null)

    /** The ticket that was on it at the last Back, null when there was none: the title page opens its list again */
    val cancelledTicket: VeraTicketFlight? get() = cancelledRef?.get()
    // (its pictures are some 9 MB: nobody keeps them once no loading screen shows them)
    @Volatile
    private var cancelledRef: java.lang.ref.WeakReference<VeraTicketFlight>? = null

    /** How a request ([begin]'s token) went: its stream showed a picture ([played]), or was given up without one. Its ticket is
     *  torn by that (TicketRipSpec.lean, report) */
    data class Outcome(val request: Int, val played: Boolean)
    val outcomes = kotlinx.coroutines.flow.MutableSharedFlow<Outcome>(extraBufferCapacity = 8)
    fun played(request: Int) { if (request > 0) outcomes.tryEmit(Outcome(request, true)) }
    fun didNotPlay(request: Int) { if (request > 0) outcomes.tryEmit(Outcome(request, false)) }

    /** The request on its way, 0 when there is none */
    val current: Int get() = token

    /** Counts Back presses on it (DetailScreen stops waiting for its pick on a new one) */
    val cancels = MutableStateFlow(0)

    /** Optional hook notified with the cancelled token when the user backs out of the starting screen */
    @Volatile
    var onCancel: ((Int) -> Unit)? = null

    /** Optional retry callback when the 40s timeout screen's Try again button is tapped */
    @Volatile
    var onTimeoutRetry: (() -> Unit)? = null

    /** Changes with each start and each Back: what was started with an older one is off */
    @Volatile
    var token = 0
        private set

    @Volatile
    internal var since = 0L
        private set

    /** Snapshot handed seamlessly to PhoneControls so both screens render one continuous surface, Lumi stage, & timeout clock. */
    data class HandoffSnapshot(
        val sinceMs: Long,
        val backdropUrl: String?,
        val statusText: String?,
        val lumiStage: LumiStagePhysics? = null,
        val ticket: VeraTicketFlight? = null,
    )

    internal val activeStage = MutableStateFlow<LumiStagePhysics?>(null)

    /** Dev-gallery-only override so `:curtain*` previews exercise the real edge-to-edge [VeraStartingScreen]. Always null in normal playback. */
    internal val previewForceStyle = MutableStateFlow<String?>(null)

    internal var clockMs: () -> Long = { SystemClock.elapsedRealtime() }

    @Volatile
    private var handoffSinceMs: Long = 0L

    @Volatile
    private var handoffBackdrop: String? = null

    @Volatile
    private var handoffStatus: String? = null

    @Volatile
    private var handoffStage: LumiStagePhysics? = null

    @Volatile
    private var handoffTicket: VeraTicketFlight? = null

    @Volatile
    private var handoffSnappedAtMs: Long = 0L

    @Volatile
    private var handoffConsumed: Boolean = false

    // The loading screen of a player that made way for another before its first picture
    private var carried: HandoffSnapshot? = null

    /**
     * A player still on its loading screen makes way for another one (a lighter stream, a spare one): the next player goes on
     * with the same screen, its Lumi and all. The 40 s start again, for the new stream. Gone after [TIMEOUT_MS], with the
     * next [begin], or when the wait is given up ([dropCarried]).
     */
    fun carry(backdropUrl: String?, statusText: String, lumiStage: LumiStagePhysics?) = synchronized(this) {
        carried = HandoffSnapshot(clockMs(), backdropUrl, statusText, lumiStage)
    }

    fun dropCarried() = synchronized(this) { carried = null }

    /**
     * Atomically captures the active cover's start timestamp, backdrop, status, and live [LumiStagePhysics] for [PhoneControls].
     * Works identically whether [PhoneControls] is constructed before [snapEnd] (normal play) or after [snapEnd] (probe path),
     * ignores snapshots older than 5s since [snapEnd] (e.g. a player that failed before building controls),
     * and clears the snapshot immediately so subsequent playbacks never inherit stale timestamps, artwork, or animations.
     */
    fun takeHandoff(): HandoffSnapshot = synchronized(this) {
        val before = carried?.takeIf { clockMs() - it.sinceMs <= TIMEOUT_MS }
        carried = null
        val activeText = text.value
        if (activeText != null && !timedOut.value) {
            handoffConsumed = true
            handoffSinceMs = 0L
            handoffSnappedAtMs = 0L
            handoffBackdrop = null
            handoffStatus = null
            handoffStage = null
            handoffTicket = null
            return HandoffSnapshot(
                sinceMs = since.takeIf { it > 0L } ?: clockMs(),
                backdropUrl = backdrop.value,
                statusText = activeText,
                lumiStage = activeStage.value,
                ticket = ticket.value,
            )
        }
        val snappedSince = handoffSinceMs
        val snappedAt = handoffSnappedAtMs
        val snappedBackdrop = handoffBackdrop
        val snappedStatus = handoffStatus
        val snappedStage = handoffStage
        val snappedTicket = handoffTicket
        handoffSinceMs = 0L
        handoffSnappedAtMs = 0L
        handoffBackdrop = null
        handoffStatus = null
        handoffStage = null
        handoffTicket = null
        handoffConsumed = false
        if (snappedSince <= 0L || (snappedAt > 0L && clockMs() - snappedAt > 5_000L)) {
            return before ?: HandoffSnapshot(0L, null, null, null)
        }
        HandoffSnapshot(snappedSince, snappedBackdrop, snappedStatus, snappedStage, snappedTicket)
    }

    private var shield: android.view.View? = null

    // Covers the Android window synchronously while Compose lays out the fallback.
    fun shieldUntilDraw(parent: android.widget.FrameLayout) {
        clearShield()
        if (!parent.isAttachedToWindow) return
        val view = android.view.View(parent.context).apply {
            setBackgroundColor(android.graphics.Color.BLACK)
            isClickable = true
            addOnAttachStateChangeListener(object : android.view.View.OnAttachStateChangeListener {
                override fun onViewAttachedToWindow(view: android.view.View) = Unit
                override fun onViewDetachedFromWindow(view: android.view.View) {
                    if (shield !== view) return
                    shield = null
                    view.visibility = android.view.View.GONE
                    android.os.Handler(android.os.Looper.getMainLooper()).post {
                        (view.parent as? android.view.ViewGroup)?.removeView(view)
                    }
                }
            })
        }
        shield = view
        parent.addView(view, android.widget.FrameLayout.LayoutParams(-1, -1))
    }

    internal fun coverDrawing() {
        val view = shield ?: return
        view.post { if (shield === view) clearShield() }
    }

    private fun clearShield() {
        val view = shield ?: return
        shield = null
        val remove = { (view.parent as? android.view.ViewGroup)?.removeView(view); Unit }
        if (android.os.Looper.myLooper() == android.os.Looper.getMainLooper()) remove() else view.post { remove() }
    }

    fun begin(
        what: String,
        instant: Boolean = false,
        requestToken: Int = 0,
        titleName: String? = null,
        backdropUrl: String? = null,
        onRetry: (() -> Unit)? = null,
        ticket: VeraTicketFlight? = null,
    ): Int = synchronized(this) {
        carried = null
        val continuing = text.value != null && !timedOut.value
        token = if (requestToken > 0) requestToken else PlaybackBus.allocateCoverToken()
        // Measure the 40s ceiling from the original Play tap; do not restart the clock on stage updates.
        if (!continuing || since == 0L) {
            since = clockMs()
            handoffSinceMs = 0L
            handoffSnappedAtMs = 0L
            handoffBackdrop = null
            handoffStatus = null
            handoffStage = null
            handoffTicket = null
            handoffConsumed = false
            val resolvedStyle = previewForceStyle.value ?: VeraLook.startScreenStyle.value
            activeStage.value = LumiStagePhysics.forStyle(resolvedStyle)
            onTimeoutRetry = onRetry
            title.value = titleName?.takeIf { it.isNotBlank() }
            backdrop.value = backdropUrl?.takeIf { it.isNotBlank() }
        } else {
            val resolvedStyle = previewForceStyle.value ?: VeraLook.startScreenStyle.value
            if (activeStage.value == null) activeStage.value = LumiStagePhysics.forStyle(resolvedStyle)
            if (onRetry != null) onTimeoutRetry = onRetry
            if (!titleName.isNullOrBlank()) title.value = titleName
            if (!backdropUrl.isNullOrBlank()) backdrop.value = backdropUrl
        }
        if (!continuing || ticket != null) this.ticket.value = ticket
        snapped.value = false
        timedOut.value = false
        instantEnter.value = instant
        text.value = what
        token
    }

    fun isCurrent(request: Int): Boolean = request > 0 && request == token && text.value != null && !timedOut.value

    /** Ended without the player: no pick to play, the streams shown to choose from, another app… */
    fun end() = synchronized(this) {
        clearShield()
        token = 0
        since = 0L
        handoffSinceMs = 0L
        handoffSnappedAtMs = 0L
        handoffBackdrop = null
        handoffStatus = null
        handoffStage = null
        handoffTicket = null
        handoffConsumed = false
        activeStage.value = null
        ticket.value = null
        previewForceStyle.value = null
        snapped.value = false
        timedOut.value = false
        instantEnter.value = false
        onTimeoutRetry = null
        text.value = null
        title.value = null
        backdrop.value = null
    }

    /** Dismissed immediately once the player itself is on screen, handing backdrop/status/Lumi stage/clock to PhoneControls. */
    fun snapEnd() = synchronized(this) {
        clearShield()
        if (!handoffConsumed && text.value != null) {
            handoffSinceMs = since.takeIf { it > 0L } ?: clockMs()
            handoffSnappedAtMs = clockMs()
            handoffBackdrop = backdrop.value
            handoffStatus = text.value
            handoffStage = activeStage.value
            handoffTicket = ticket.value
        } else {
            handoffSinceMs = 0L
            handoffSnappedAtMs = 0L
            handoffBackdrop = null
            handoffStatus = null
            handoffStage = null
            handoffTicket = null
        }
        handoffConsumed = false
        activeStage.value = null
        ticket.value = null
        previewForceStyle.value = null
        token = 0
        since = 0L
        snapped.value = true
        timedOut.value = false
        instantEnter.value = false
        onTimeoutRetry = null
        text.value = null
        title.value = null
        backdrop.value = null
    }

    fun cancel() = synchronized(this) {
        clearShield()
        val cancelled = token
        cancelledRef = ticket.value?.let { java.lang.ref.WeakReference(it) }
        token = 0
        since = 0L
        handoffSinceMs = 0L
        handoffSnappedAtMs = 0L
        handoffBackdrop = null
        handoffStatus = null
        handoffStage = null
        handoffTicket = null
        handoffConsumed = false
        activeStage.value = null
        ticket.value = null
        previewForceStyle.value = null
        snapped.value = false
        timedOut.value = false
        instantEnter.value = false
        onTimeoutRetry = null
        text.value = null
        title.value = null
        backdrop.value = null
        cancels.value = cancels.value + 1
        if (cancelled > 0) onCancel?.invoke(cancelled)
    }

    internal fun markTimedOut() = synchronized(this) {
        val expired = token
        cancelledRef = null
        token = 0
        didNotPlay(expired)
        timedOut.value = true
        cancels.value = cancels.value + 1
        if (expired > 0) onCancel?.invoke(expired)
    }
}

internal fun veraStageBeamIntensity(status: String): Float = when {
    status.startsWith("Starting", ignoreCase = true) -> 0.72f
    status.startsWith("Picking up", ignoreCase = true) -> 0.56f
    status.startsWith("Finding", ignoreCase = true) -> 0.36f
    else -> 0.72f
}

/**
 * Zero-recomposition, zero-allocation overhead tungsten projector aperture shared by [VeraStartingScreen]
 * and [PhoneControls]. Reads animation state strictly inside `drawWithCache` onDrawBehind.
 */
@Composable
fun ProjectionApertureBackdrop(
    intensity: Float,
    calm: Boolean,
    modifier: Modifier = Modifier,
) {
    val targetIntensity = intensity.coerceIn(0.15f, 1f)
    val smoothIntensityState = animateFloatAsState(
        targetValue = targetIntensity,
        animationSpec = tween(if (calm) 0 else VeraMotion.Dur.Slow, easing = VeraMotion.EaseOut),
        label = "apertureIntensity",
    )
    val breathState = if (calm) null else {
        val inf = rememberInfiniteTransition(label = "apertureBreath")
        inf.animateFloat(
            initialValue = 0.90f,
            targetValue = 1.0f,
            animationSpec = infiniteRepeatable(
                animation = tween(1800, easing = VeraMotion.Standard),
                repeatMode = RepeatMode.Reverse,
            ),
            label = "aperturePulse",
        )
    }

    Spacer(
        modifier
            .fillMaxSize()
            .drawWithCache {
                val w = size.width
                val h = size.height
                val cx = w * 0.5f
                val beamBottom = h * 0.76f
                val bloomR = w.coerceAtLeast(h) * 0.52f
                val bloomBrush = Brush.radialGradient(
                    0f to VeraTokens.LumiBeamCore.copy(alpha = 0.22f),
                    0.42f to VeraTokens.BrandAmber.copy(alpha = 0.11f),
                    1f to Color.Transparent,
                    center = Offset(cx, 0f),
                    radius = bloomR,
                )
                val coneWTop = (w * 0.18f).coerceAtLeast(96f)
                val coneWBot = (w * 0.44f).coerceAtLeast(240f)
                val conePath = Path().apply {
                    moveTo(cx - coneWTop, 0f)
                    lineTo(cx + coneWTop, 0f)
                    lineTo(cx + coneWBot, beamBottom)
                    lineTo(cx - coneWBot, beamBottom)
                    close()
                }
                val coneBrush = Brush.verticalGradient(
                    0f to VeraTokens.LumiBeamCore.copy(alpha = 0.15f),
                    0.45f to VeraTokens.BrandAmber.copy(alpha = 0.08f),
                    0.85f to VeraTokens.BrandCopper.copy(alpha = 0.02f),
                    1f to Color.Transparent,
                    startY = 0f,
                    endY = beamBottom,
                )
                onDrawBehind {
                    val alpha = (smoothIntensityState.value * (breathState?.value ?: 1f)).coerceIn(0f, 1f)
                    drawCircle(brush = bloomBrush, radius = bloomR, center = Offset(cx, 0f), alpha = alpha)
                    drawPath(path = conePath, brush = coneBrush, alpha = alpha)
                }
            },
    )
}

/**
 * Single shared Projection Darkroom pre-video curtain rendered identically by both [VeraStartingScreen]
 * (in MainActivity) and [PhoneControls] (in PlayerActivity before frame 1), so the activity handoff is
 * visually seamless, zero-recomposition per frame, and always provides an on-screen Back exit + Error recovery.
 */
@Composable
fun VeraPreVideoCurtain(
    titleText: String?,
    statusText: String,
    backdropUrl: String?,
    apertureIntensity: Float,
    calm: Boolean,
    timedOut: Boolean,
    onBack: () -> Unit,
    onRetry: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
    startStyle: String = VeraLook.startScreenStyle.value,
    stagePhysics: LumiStagePhysics? = null,
    /** 0..1 while the player takes the curtain away: everything fades, and Lumi ducks out on its own ([LumiGoodbye]). */
    exit: LumiExit = LumiStays,
    /** Where the title and what's said under it end, from the top in px: the player's offer goes under it */
    onWordsEnd: ((Int) -> Unit)? = null,
    /** The ticket tapped in the stream list: it rips over a still of that list, and stays here in the title's place */
    ticket: VeraTicketFlight? = null,
) {
    if (ticket == null || timedOut) {
        VeraCurtain(titleText, statusText, backdropUrl, apertureIntensity, calm, timedOut, onBack, onRetry, modifier, startStyle, stagePhysics, exit, onWordsEnd)
        return
    }
    val clock = ticketClock(ticket, calm)
    var corner by remember { mutableStateOf(Offset.Zero) }
    var size by remember { mutableStateOf(IntSize.Zero) }
    var middle by remember { mutableStateOf<Offset?>(null) }
    // (the player can open with the phone on its side: there is no list to rip it from there. Its size is known a layout later)
    val still = ticket.still
    val rips = ticket.cue?.rips == true && !calm && (still == null || size == IntSize.Zero || (still.width == size.width && still.height == size.height))
    Box(
        modifier.fillMaxSize().onGloballyPositioned { corner = it.positionInWindow(); size = it.size }
            .pointerInput(Unit) { detectTapGestures { } },
    ) {
        TicketStill(ticket, rips, { ticketDark(ticket, rips, clock.value) }) { corner }
        VeraCurtain(
            titleText, statusText, backdropUrl, apertureIntensity, calm, false, onBack, onRetry,
            // (never quite 0: Android leaves what can't be seen out for a screen reader, and doesn't say when it can)
            Modifier.graphicsLayer { alpha = ticketDark(ticket, rips, clock.value).coerceAtLeast(.002f) }, startStyle, stagePhysics, exit, onWordsEnd,
            ticket = VeraCurtainTicket(ticket.h, { middle = it?.minus(corner) }) { ticketWords(rips, clock.value) }.takeIf { ticket.cue == null || ticket.art != null },
        )
        TicketOnTop(ticket, rips, clock, { corner }, { middle }, stays = true) { curtainFade(exit.now()) }
    }
}

/** Room for a ticket [h] dp tall in the title's place: [onMiddle] says where in the window its middle is, [words] how far what's under it has come */
private class VeraCurtainTicket(val h: Float, val onMiddle: (Offset?) -> Unit, val words: () -> Float)

@Composable
private fun VeraCurtain(
    titleText: String?,
    statusText: String,
    backdropUrl: String?,
    apertureIntensity: Float,
    calm: Boolean,
    timedOut: Boolean,
    onBack: () -> Unit,
    onRetry: (() -> Unit)?,
    modifier: Modifier,
    startStyle: String,
    stagePhysics: LumiStagePhysics?,
    exit: LumiExit,
    onWordsEnd: ((Int) -> Unit)?,
    ticket: VeraCurtainTicket? = null,
) {
    val useLumi = startStyle == "lumi" || startStyle == "lumi_flare" || startStyle == "lumi_spiral"
    // Read Ken Burns scale strictly inside graphicsLayer so the screen NEVER recomposes per frame.
    val kenBurnsState = if (calm || timedOut) null else {
        val inf = rememberInfiniteTransition(label = "curtainBackdropScale")
        inf.animateFloat(
            initialValue = 1.0f,
            targetValue = 1.04f,
            animationSpec = infiniteRepeatable(
                animation = tween(7500, easing = LinearEasing),
                repeatMode = RepeatMode.Reverse,
            ),
            label = "curtainKenBurns",
        )
    }

    Box(
        modifier
            .fillMaxSize()
            .pointerInput(Unit) { detectTapGestures { } },
        contentAlignment = Alignment.Center,
    ) {
        // 1. The dark ground and the film's backdrop. They fade as one while Lumi leaves over them.
        Box(
            Modifier
                .fillMaxSize()
                .graphicsLayer { alpha = curtainFade(exit.now()) }
                .background(Color.Black),
        ) {
            // Static blurred film backdrop scaled strictly in GPU graphicsLayer (never re-blurred per frame!)
            if (!backdropUrl.isNullOrBlank() && !timedOut) {
                Box(
                    Modifier
                        .fillMaxSize()
                        .graphicsLayer {
                            val s = kenBurnsState?.value ?: 1.02f
                            scaleX = s
                            scaleY = s
                            alpha = if (Build.VERSION.SDK_INT >= 31) 0.22f else 0.14f
                        },
                ) {
                    AsyncImage(
                        model = backdropUrl,
                        contentDescription = null,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier
                            .fillMaxSize()
                            .then(if (Build.VERSION.SDK_INT >= 31) Modifier.blur(26.dp) else Modifier),
                    )
                }
                Box(
                    Modifier
                        .fillMaxSize()
                        .background(
                            Brush.verticalGradient(
                                0f to Color.Black.copy(alpha = 0.72f),
                                0.45f to Color.Black.copy(alpha = 0.58f),
                                1f to Color.Black.copy(alpha = 0.94f),
                            ),
                        ),
                )
            }
        }

        // 2. Stage layer: Projection Darkroom aperture ("cinema"), classic Lumi ("lumi"), ember-flare Lumi ("lumi_flare")
        //    OR the v10 star-spiral Lumi ("lumi_spiral")
        if (!timedOut) {
            when (startStyle) {
                "lumi_flare" -> {
                    val activePhysics = stagePhysics?.takeIf { it.flareMode } ?: remember { LumiStagePhysics(flareMode = true) }
                    LumiCoversScreen()
                    VeraLumiFlareStage(
                        physics = activePhysics,
                        apertureIntensity = apertureIntensity,
                        calm = calm,
                        exit = exit,
                    )
                }
                "lumi_spiral" -> {
                    val activePhysics = stagePhysics?.takeIf { it.spiralMode } ?: remember { LumiStagePhysics(spiralMode = true) }
                    LumiCoversScreen()
                    VeraLumiSpiralStage(
                        physics = activePhysics,
                        apertureIntensity = apertureIntensity,
                        calm = calm,
                        exit = exit,
                    )
                }
                "lumi" -> {
                    val activePhysics = stagePhysics?.takeIf { it.matchesStyle("lumi") } ?: remember { LumiStagePhysics() }
                    LumiCoversScreen()
                    VeraLumiStage(
                        physics = activePhysics,
                        apertureIntensity = apertureIntensity,
                        calm = calm,
                        exit = exit,
                    )
                }
                else -> {
                    ProjectionApertureBackdrop(
                        intensity = apertureIntensity,
                        calm = calm,
                    )
                }
            }
        }

        // 3. Center/top stage: calm pre-video status OR Lumi Error timeout recovery
        if (timedOut) {
            Column(
                modifier = Modifier
                    .widthIn(max = 360.dp)
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = VeraSpace.section, vertical = VeraSpace.xxl),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                LumiCompanion(mood = LumiMood.Error, size = 104.dp, interactive = false, depth = LumiDepth.Curtain)
                Spacer(Modifier.height(VeraSpace.lg))
                Text(
                    "Taking too long to start.",
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    color = VeraTokens.Ivory,
                    style = MaterialTheme.typography.displaySmall,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(VeraSpace.sm))
                Text(
                    "The stream didn't answer in time. Check your connection or pick another source.",
                    color = VeraTokens.TextSecondary,
                    style = MaterialTheme.typography.bodyMedium,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(VeraSpace.xxl))
                Row(horizontalArrangement = Arrangement.spacedBy(VeraSpace.md)) {
                    if (onRetry != null) {
                        Box(
                            Modifier
                                .heightIn(min = 48.dp)
                                .veraPress(0.96f)
                                .clip(CircleShape)
                                .background(VeraTokens.LightSurface)
                                .clickable(role = Role.Button, onClick = onRetry)
                                .padding(horizontal = VeraSpace.xxl, vertical = VeraSpace.md),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text("Try again", color = VeraTokens.OnLight, style = MaterialTheme.typography.labelLarge)
                        }
                    }
                    Box(
                        Modifier
                            .heightIn(min = 48.dp)
                            .veraPress(0.96f)
                            .clip(CircleShape)
                            .background(VeraTokens.GlassButton)
                            .clickable(role = Role.Button, onClick = onBack)
                            .padding(horizontal = VeraSpace.xxl, vertical = VeraSpace.md),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text("Go back", color = VeraTokens.Ivory, style = MaterialTheme.typography.labelLarge)
                    }
                }
            }
        } else {
            val isLandscape = androidx.compose.ui.platform.LocalConfiguration.current.let { it.screenWidthDp > it.screenHeightDp }
            // In Lumi mode, sit cleanly in the upper darkroom space over a soft darkroom scrim (>= 8:1 WCAG AAA contrast across all moods)
            // and keep compact 1-line layout in landscape so title/status never collide with kinetic rays even at 1.3x font scale.
            Box(
                modifier = Modifier
                    .graphicsLayer { alpha = curtainFade(exit.now()) }
                    .then(
                        if (useLumi) {
                            Modifier
                                .align(Alignment.TopCenter)
                                .fillMaxWidth()
                                .background(
                                    Brush.verticalGradient(
                                        0f to Color.Black.copy(alpha = 0.72f),
                                        0.68f to Color.Black.copy(alpha = 0.48f),
                                        1f to Color.Transparent,
                                    ),
                                )
                                .windowInsetsPadding(WindowInsets.safeDrawing)
                                .padding(
                                    top = if (isLandscape) 14.dp else 56.dp,
                                    bottom = if (isLandscape) 14.dp else 24.dp,
                                    start = 58.dp,
                                    end = 58.dp,
                                )
                        } else {
                            Modifier.padding(horizontal = VeraSpace.section)
                        },
                    ),
                contentAlignment = Alignment.Center,
            ) {
                Column(
                    modifier = Modifier.widthIn(max = 420.dp)
                        .onGloballyPositioned { onWordsEnd?.invoke(it.boundsInRoot().bottom.toInt()) },
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center,
                ) {
                    // (on its side Lumi leaves no room above for a ticket)
                    val held = ticket?.takeIf { !useLumi || !isLandscape }
                    if (held != null) {
                        val gone = androidx.compose.runtime.rememberUpdatedState(held.onMiddle)
                        DisposableEffect(Unit) { onDispose { gone.value(null) } }
                        Spacer(
                            Modifier.fillMaxWidth().height(held.h.dp).semantics { titleText?.let { contentDescription = it } }
                                .onGloballyPositioned { held.onMiddle(it.localToWindow(Offset(it.size.width / 2f, it.size.height / 2f))) },
                        )
                        if (!useLumi) {
                            Spacer(Modifier.height(VeraSpace.xl))
                            Box(Modifier.graphicsLayer { alpha = held.words() }) { TicketHoles(calm) }
                        }
                    } else if (!useLumi) {
                        VeraCinemaArc(
                            size = 28.dp,
                            strokeWidth = 2.dp,
                            color = VeraTokens.BrandAmber,
                        )
                    }
                    if (held == null && !titleText.isNullOrBlank()) {
                        if (!useLumi) Spacer(Modifier.height(VeraSpace.xl))
                        Text(
                            text = titleText,
                            color = VeraTokens.Ivory,
                            style = if (useLumi) MaterialTheme.typography.titleLarge else MaterialTheme.typography.headlineSmall,
                            fontWeight = FontWeight.Bold,
                            textAlign = TextAlign.Center,
                            maxLines = if (useLumi && isLandscape) 1 else 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    if (statusText.isNotBlank()) {
                        Spacer(Modifier.height(if (useLumi) VeraSpace.sm else VeraSpace.md))
                        // Single polite liveRegion on the container so TalkBack announces once, never twice during cross-fade.
                        Row(
                            Modifier.graphicsLayer { alpha = held?.words?.invoke()?.coerceAtLeast(.002f) ?: 1f },
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm),
                        ) {
                            if (useLumi) {
                                VeraCinemaArc(
                                    size = 14.dp,
                                    strokeWidth = 1.75.dp,
                                    color = VeraTokens.BrandAmber,
                                )
                            }
                            Box(
                                Modifier.semantics(mergeDescendants = true) {
                                    liveRegion = LiveRegionMode.Polite
                                    contentDescription = statusText
                                },
                                contentAlignment = Alignment.Center,
                            ) {
                                AnimatedContent(
                                    targetState = statusText,
                                    transitionSpec = {
                                        if (calm) {
                                            EnterTransition.None togetherWith ExitTransition.None
                                        } else {
                                            (fadeIn(tween(VeraMotion.Dur.Exit, easing = VeraMotion.EaseOut)) +
                                                slideInVertically(tween(VeraMotion.Dur.Exit, easing = VeraMotion.EaseOut)) { it / 4 }) togetherWith
                                                (fadeOut(tween(VeraMotion.Dur.Press, easing = VeraMotion.Accelerate)) +
                                                    slideOutVertically(tween(VeraMotion.Dur.Press, easing = VeraMotion.Accelerate)) { -it / 4 })
                                        }
                                    },
                                    label = "curtainStatus",
                                ) { status ->
                                    Text(
                                        text = status,
                                        color = if (useLumi) VeraTokens.Ivory.copy(alpha = 0.92f) else VeraTokens.TextSecondary,
                                        style = MaterialTheme.typography.bodyMedium.copy(
                                            fontWeight = FontWeight.Medium,
                                            fontFeatureSettings = "tnum",
                                        ),
                                        textAlign = TextAlign.Center,
                                        maxLines = if (useLumi && isLandscape) 1 else 3,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        // 4. Always-accessible top-start Back/Close button rendered LAST so it stays above the full-width top scrim for both contrast & touch
        Box(
            Modifier
                .align(Alignment.TopStart)
                .graphicsLayer { alpha = curtainFade(exit.now()) }
                .windowInsetsPadding(WindowInsets.safeDrawing)
                .padding(horizontal = VeraSpace.md, vertical = VeraSpace.sm)
                .size(48.dp)
                .veraPress(0.92f)
                .clip(CircleShape)
                .clickable(role = Role.Button, onClick = onBack),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                VeraUiIcons.ArrowBack,
                contentDescription = "Cancel playback",
                tint = VeraTokens.Ivory.copy(alpha = 0.84f),
                modifier = Modifier.size(22.dp),
            )
        }
    }
}

@Composable
fun VeraStartingScreen() {
    val what by VeraStarting.text.collectAsState()
    val titleText by VeraStarting.title.collectAsState()
    val backdropUrl by VeraStarting.backdrop.collectAsState()
    val activeStage by VeraStarting.activeStage.collectAsState()
    val ticket by VeraStarting.ticket.collectAsState()
    val timedOut by VeraStarting.timedOut.collectAsState()
    val snapped by VeraStarting.snapped.collectAsState()
    val instantEnter by VeraStarting.instantEnter.collectAsState()
    val shown = what != null || timedOut

    LaunchedEffect(shown, timedOut) {
        if (!shown || timedOut) return@LaunchedEffect
        while (VeraStarting.text.value != null && !VeraStarting.timedOut.value) {
            if (SystemClock.elapsedRealtime() - VeraStarting.since >= VeraStarting.TIMEOUT_MS) {
                VeraStarting.markTimedOut()
                break
            }
            delay(150)
        }
    }

    val activity = LocalContext.current as? android.app.Activity
    DisposableEffect(shown, activity) {
        val before = activity?.requestedOrientation
        if (shown && activity != null) activity.requestedOrientation = android.content.pm.ActivityInfo.SCREEN_ORIENTATION_FULL_USER
        onDispose { if (shown && activity != null && before != null) activity.requestedOrientation = before }
    }

    val calm = VeraCalm.current()
    val previewForceStyle by VeraStarting.previewForceStyle.collectAsState()
    val lastStatus = remember { arrayOf("") }
    what?.let { lastStatus[0] = it }
    val lastTitle = remember { arrayOf<String?>(null) }
    titleText?.let { lastTitle[0] = it }
    // Keep last non-null Lumi stage & mode across the 140ms Back exit fade so Lumi never snaps off-screen mid-fade.
    val lastStage = remember { arrayOf<LumiStagePhysics?>(null) }
    activeStage?.let { lastStage[0] = it }
    val lastTicket = remember { arrayOf<VeraTicketFlight?>(null) }
    if (shown) lastTicket[0] = ticket
    val lastStartStyle = remember { arrayOf("cinema") }
    if (shown) lastStartStyle[0] = previewForceStyle ?: VeraLook.startScreenStyle.value

    AnimatedVisibility(
        visible = shown,
        // (a ticket brings it in itself, once there's something to show)
        enter = if (calm || instantEnter || ticket != null) EnterTransition.None else fadeIn(tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut)),
        exit = if (snapped || calm) ExitTransition.None else fadeOut(tween(VeraMotion.Dur.Exit, easing = VeraMotion.Accelerate)),
    ) {
        BackHandler(enabled = shown) { VeraStarting.cancel() }
        DisposableEffect(Unit) { onDispose { lastTicket[0] = null } }
        VeraPreVideoCurtain(
            titleText = titleText ?: lastTitle[0],
            statusText = lastStatus[0],
            backdropUrl = backdropUrl,
            apertureIntensity = veraStageBeamIntensity(lastStatus[0]),
            calm = calm,
            timedOut = timedOut,
            onBack = { VeraStarting.cancel() },
            onRetry = VeraStarting.onTimeoutRetry,
            startStyle = lastStartStyle[0],
            stagePhysics = activeStage ?: lastStage[0],
            ticket = lastTicket[0],
            modifier = Modifier.drawWithContent {
                drawContent()
                if (shown && instantEnter) VeraStarting.coverDrawing()
            },
        )
    }
}
