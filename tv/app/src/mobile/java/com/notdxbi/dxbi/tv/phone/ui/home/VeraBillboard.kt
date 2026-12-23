package com.notdxbi.dxbi.tv.phone.ui.home

import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.animation.Animatable
import androidx.compose.animation.AnimatedContent
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil3.SingletonImageLoader
import coil3.compose.AsyncImage
import coil3.request.ImageRequest
import com.notdxbi.dxbi.tv.phone.Title
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.Gutter
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraPrefetchLevel
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraPrefetchOnScreen
import com.notdxbi.dxbi.tv.phone.ui.settings.VeraWelcome
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraBarEdge
import com.notdxbi.dxbi.tv.phone.ui.shared.rememberVeraPoster
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPoster
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPosterWords
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCardSwipe
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.rememberTouchExploration
import com.notdxbi.dxbi.tv.phone.ui.shared.rememberVeraCardSwipe
import com.notdxbi.dxbi.tv.phone.ui.shared.veraCardSwipe
import com.notdxbi.dxbi.tv.phone.ui.shared.veraCinemaRimBrush
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.shared.veraSwipedCard
import com.notdxbi.dxbi.tv.phone.ui.shimmer
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

/** Cold-start/switch billboard shimmer sized with the same upright [VeraBillboard.fit] & [VeraRadius.Hero] corners. */
@Composable
fun VeraBillboardPlaceholder() {
    val config = LocalConfiguration.current
    val wide = config.screenWidthDp > config.screenHeightDp
    val density = LocalDensity.current
    val inset = WindowInsets.safeDrawing.getTop(density).toFloat()
    Box(
        Modifier.padding(horizontal = VeraSpace.gutter)
            .fillMaxWidth()
            .then(if (wide) Modifier.aspectRatio(3.2f) else VeraBillboard.fit(inset))
            .clip(RoundedCornerShape(VeraRadius.Hero))
            .shimmer(),
    )
}

/** Home's card (dx.bi's Billboard, a pager with dots, before) */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun VeraBillboardCard(
    slides: List<Title>,
    onOpen: (Title) -> Unit,
    onPlay: (Title) -> Unit,
    continueIds: Set<String> = emptySet(),
    scrolling: () -> Boolean = { false },
    onStopRotating: (onDone: () -> Unit) -> Unit = {},
    onSessionResumeNotice: () -> Unit = {},
    onOpenBillboardSettings: () -> Unit = {},
    seconds: suspend () -> Int,
) {
    val context = LocalContext.current
    val config = LocalConfiguration.current
    val wide = config.screenWidthDp > config.screenHeightDp
    val calm = VeraCalm.current()
    val calmNow by rememberUpdatedState(calm)
    // (kept while Home scrolls the card away and back; starts on first slide not already in Continue Watching).
    // The title shown is kept by type:id, not by its place: the list is replaced up to four times as Home loads
    // (saved, live, upgraded, later), and the same place then held another title. A title the new list no longer
    // has stays on screen until the next turn, which goes on from its old place.
    val start = freshBillboardStart(slides, continueIds)
    var shownKey by rememberSaveable { mutableStateOf(slides.getOrNull(start)?.let(::billboardKey)) }
    var anchor by rememberSaveable { mutableIntStateOf(start) }
    var userMoved by rememberSaveable { mutableStateOf(false) }
    var autoMoved by remember { mutableStateOf(false) }
    // (titles shown on this card, for one the list has since dropped: it stays on screen, and leaves in the slide)
    val seenTitles = remember { HashMap<String, Title>() }
    // (set once the card has drawn: Continue Watching moves the first title only before anyone has seen it)
    val drawn = remember { BooleanArray(1) }
    val pick = billboardPick(slides, shownKey, anchor, seenTitles)
    val shown = pick.shown
    seenTitles[billboardKey(shown)] = shown
    if (seenTitles.size > 64) seenTitles.keys.retainAll(slides.mapTo(HashSet(), ::billboardKey) + billboardKey(shown))
    LaunchedEffect(slides) { if (pick.at >= 0 && pick.at != anchor) anchor = pick.at }
    LaunchedEffect(slides, continueIds) {
        if (!drawn[0] && !userMoved && !autoMoved && slides.isNotEmpty() && continueIds.isNotEmpty() && shown.id in continueIds) {
            val fresh = freshBillboardStart(slides, continueIds)
            shownKey = billboardKey(slides[fresh])
            anchor = fresh
        }
    }
    var held by remember { mutableStateOf(false) }
    var interactionKey by remember { mutableIntStateOf(0) }
    val swipe = rememberVeraCardSwipe()
    fun moveBy(step: Int, velocity: Float) {
        val now = billboardPick(slides, shownKey, anchor, seenTitles)
        val to = billboardStep(slides.size, now.at, anchor, step)
        swipe.go(billboardKey(now.shown), billboardKey(slides[to]), step, velocity, calmNow)
        shownKey = billboardKey(slides[to])
        anchor = to
    }
    val moveNow by rememberUpdatedState(@androidx.compose.runtime.DontMemoize { step: Int, velocity: Float -> moveBy(step, velocity) })
    // (the app's screen: Compose's context here is the activity it was set in)
    val screen = System.identityHashCode(context)
    val t = VeraBillboard.steady(shown, screen)
    // (the banner's title is the likeliest to be opened: its page is fetched first)
    VeraPrefetchOnScreen(t, VeraPrefetchLevel.Likely)
    // Persist latest Continue Watching reach and bar top off-main without recomposing Home's card
    LaunchedEffect(context) {
        snapshotFlow { VeraBillboard.reach.floatValue to VeraBarEdge.top.floatValue }
            .collect { (r, b) -> VeraBillboard.saveFit(context, r, b) }
    }
    // the next title after Settings → Home → Billboard rotation (asked before each wait: a change there
    // counts from the next title on); "Don't rotate" (0) keeps the one on screen. A new list of titles
    // starts the wait again, so a title that just arrived gets its full time.
    // Not while a sheet is over Home (Watch party: VeraBillboard.covered), nor with Android's animations off:
    // the title stays still; a sheet closing starts the wait again.
    // Nor while TalkBack is on (followed live), unless its Resume action asked for it, nor while the card has keyboard or
    // accessibility focus, nor after its Pause action (UX audit #1, WCAG 2.2.2: billboardTurns).
    val covered by VeraBillboard.covered.collectAsState()
    // One pause state for the Pause/Play button, its menu and TalkBack's Pause action: [rotation] is the viewer's
    // choice (Auto follows the screen reader), [intervalZero]/[sessionResume] the "Don't rotate" setting's side.
    val touchExploration by rememberTouchExploration()
    var rotation by rememberSaveable { mutableStateOf(BillboardRotation.Auto) }
    var focused by remember { mutableStateOf(false) }
    var intervalZero by remember { mutableStateOf(false) }
    var sessionResume by rememberSaveable { mutableStateOf(false) }
    var lastPositiveWait by rememberSaveable { mutableIntStateOf(0) }
    var stopMenuOpen by remember { mutableStateOf(false) }
    val heldStill = billboardHeldStill(rotation, touchExploration)
    val turns = billboardTurns(rotation, touchExploration, focused, covered, calm)
    val turnsNow by rememberUpdatedState(turns)
    val sessionResumeNow by rememberUpdatedState(sessionResume)
    val scrollingNow by rememberUpdatedState(scrolling)
    val secondsNow by rememberUpdatedState(seconds)
    val toggleScope = rememberCoroutineScope()
    // Seed intervalZero/lastPositiveWait immediately even when starting paused or after recreation.
    LaunchedEffect(slides) {
        val raw = secondsNow()
        intervalZero = raw <= 0
        if (raw > 0) lastPositiveWait = raw
    }
    LaunchedEffect(slides, turns, sessionResume) {
        if (!turns) return@LaunchedEffect
        fun isBusy() = held || stopMenuOpen || scrollingNow() || VeraBillboard.showing.floatValue < 0.5f
        while (true) {
            if (isBusy()) {
                snapshotFlow { isBusy() }.first { !it }
                continue
            }
            val seqAtStart = interactionKey
            val rawWait = seconds()
            if (rawWait > 0) {
                lastPositiveWait = rawWait
                if (intervalZero) {
                    intervalZero = false
                    sessionResume = false
                }
            } else {
                intervalZero = true
            }
            val wait = billboardEffectiveInterval(rawWait, sessionResumeNow, lastPositiveWait)
            if (wait <= 0 || slides.size <= 1) { delay(5000); continue }
            val interrupted = withTimeoutOrNull(wait * 1000L) {
                snapshotFlow { isBusy() || interactionKey != seqAtStart || !turnsNow }.first { it }
            }
            // (billboardTurns already folds in the viewer's Pause, TalkBack, focus, a sheet and calm: "paused" here is all of it)
            if (interrupted == null && !held && interactionKey == seqAtStart &&
                billboardCanRotate(!turnsNow, covered, calmNow, scrollingNow(), VeraBillboard.showing.floatValue, slides.size, wait)
            ) {
                autoMoved = true
                moveNow(1, 0f)
            }
        }
    }
    // still as the viewer sees it: their Pause (or TalkBack's default), or "Don't rotate" not resumed for this visit
    val still = billboardStill(heldStill, intervalZero, sessionResume)
    // (the button, its menu and TalkBack's Pause/Resume action all come here)
    fun toggleRotation() {
        val wasStill = still
        toggleScope.launch {
            val live = secondsNow()
            if (live > 0) lastPositiveWait = live
            val next = billboardToggleTransition(wasStill, live)
            rotation = next.choice
            intervalZero = next.intervalZero
            sessionResume = next.sessionResume
            if (next.showSessionResumeNotice) onSessionResumeNotice()
            interactionKey++
        }
    }
    // the next title's picture and colour, ready before it shows
    val next = VeraBillboard.steady(slides[billboardStep(slides.size, pick.at, anchor, 1)], screen)
    LaunchedEffect(next.id, next.poster, wide) {
        // (at the card's own size: the picture loaded ahead is the one the card then draws, from memory)
        when (val r = VeraBillboard.request(context, VeraBillboard.picture(next, wide), wide)) {
            is ImageRequest -> SingletonImageLoader.get(context).enqueue(r)
            is String -> SingletonImageLoader.get(context).enqueue(ImageRequest.Builder(context).data(r).build())
        }
    }
    VeraBillboard.colourOf(VeraBillboard.picture(next, wide))
    // the posters of the plugin's next change (every third opening), downloaded once Home has settled (and
    // whenever the plugin names others)
    val upcoming by VeraBillboard.upcoming
    LaunchedEffect(upcoming) {
        if (upcoming.isEmpty()) return@LaunchedEffect
        delay(12000)
        VeraBillboard.fetchUpcoming(context, upcoming)
    }

    // (Settings → Look & sound → Poster colour & Accent colour; proved cycle-free in vera/proofs/AccentThemeSpec.lean)
    val mode by VeraLook.posterColour
    val accentKey by Dx.veraAccentKey
    val raw = if (mode != "off" || accentKey == "poster") VeraBillboard.colourOf(VeraBillboard.picture(t, wide)) else null
    val baseAccent = Dx.BaseAccent
    val posterUiAccent = raw?.let { VeraLook.posterAccentOf(it) }
    LaunchedEffect(posterUiAccent, accentKey) {
        Dx.veraPosterAccent.value = if (accentKey == "poster") posterUiAccent else null
    }
    val target = when (mode) {
        "off" -> null
        "accent" -> VeraLook.accentGlow(baseAccent)
        else -> raw?.let { VeraLook.blend(it, baseAccent) }
    }
    val targetNow by rememberUpdatedState(target)
    val shownAnim = remember { Animatable(target ?: Color.Transparent) }
    LaunchedEffect(target, calm) {
        val goal = target ?: Color.Transparent
        if (calm) shownAnim.snapTo(goal)
        else shownAnim.animateTo(goal, VeraMotion.billboardTintSpec)
    }
    LaunchedEffect(shownAnim) {
        snapshotFlow { shownAnim.value }.collect { c ->
            VeraBillboard.colour.value = if (targetNow == null && c.alpha < 0.02f) null else c
        }
    }
    DisposableEffect(Unit) {
        onDispose {
            held = false
            VeraBillboard.showing.floatValue = 0f
        }
    }

    val density = LocalDensity.current
    // Home's list starts its first card under the header: the insets and HomeScreen's spacer (112 dp, 98 once the
    // welcome has made the header small: VeraWelcome; read while drawing and placing, as it moves)
    val inset = WindowInsets.safeDrawing.getTop(density).toFloat()
    fun above() = inset + with(density) { VeraWelcome.lerp(VeraWelcome.SPACE_BIG, VeraWelcome.SPACE_SMALL, VeraWelcome.progress.floatValue).toPx() }
    val below = with(density) { 240.dp.toPx() }
    val shape = BillboardShape
    val raisedFallback = Dx.Raised
    val steadyEnd = lerp(target ?: VeraTokens.ObsidianGround, VeraTokens.ObsidianGround, 0.34f)
    // (the page grows out of the card: VeraTitlePage.kt)
    val page = rememberVeraPoster(t, VeraRadius.Hero)
    val openPage: (Title) -> Unit = { s -> if (page != null && s.id == t.id) page.open { onOpen(s) } else onOpen(s) }
    Box(
        Modifier.fillMaxWidth()
            // the card's colour behind it: from the top of the screen, solid to the card's middle, then
            // fading into the ground under it (read in draw phase so colour morphs never recompose Home)
            .drawWithCache {
                val bottom = size.height + below
                var lastShown = Color.Unspecified
                var lastTop = Float.NaN
                var cachedBrush: Brush? = null
                onDrawBehind {
                    val shown = shownAnim.value
                    if (shown.alpha > 0f) {
                        val top = -above()
                        val brush = if (cachedBrush != null && shown == lastShown && top == lastTop) cachedBrush!!
                        else Brush.verticalGradient(0f to shown, 0.52f to shown, 0.76f to shown.copy(alpha = shown.alpha * 0.44f), 0.90f to shown.copy(alpha = shown.alpha * 0.14f), 1f to Color.Transparent, startY = top, endY = bottom).also {
                            cachedBrush = it
                            lastShown = shown
                            lastTop = top
                        }
                        drawRect(
                            brush,
                            topLeft = Offset(0f, top),
                            size = Size(size.width, bottom - top),
                        )
                    }
                }
            }
            .onGloballyPositioned { c ->
                val b = c.boundsInWindow()
                val h = c.size.height.toFloat()
                VeraBillboard.showing.floatValue = if (h > 0f) ((b.bottom - above()) / h).coerceIn(0f, 1f) else 0f
            },
    ) {
        Box(
            Modifier.padding(horizontal = VeraSpace.gutter).fillMaxWidth().then(if (wide) Modifier.aspectRatio(3.2f) else VeraBillboard.fit(inset)).veraPoster(page)
                .clip(shape)
                .drawBehind {
                    drawn[0] = true
                    val shown = shownAnim.value
                    drawRect(lerp(if (shown.alpha > 0f) shown else raisedFallback, VeraTokens.ObsidianGround, 0.35f))
                }
                .border(1.dp, veraCinemaRimBrush, shape)
                .veraCardSwipe(
                    swipe,
                    enabled = slides.size > 1,
                    calm = calm,
                    onHeld = { held = it },
                    onHoldEnd = { interactionKey++ },
                    onStep = { step, velocity ->
                        userMoved = true
                        moveNow(step, velocity)
                        interactionKey++
                    },
                )
                // (keyboard focus on the card or its buttons holds it still; so does TalkBack's, as touch exploration)
                .onFocusChanged { focused = it.hasFocus }
                .semantics {
                    // (TalkBack and Switch Access: the swipe's turns and the Pause as actions; with it still, a change
                    // the viewer asked for is read out)
                    if (!turns) liveRegion = LiveRegionMode.Polite
                    customActions = buildList {
                        if (slides.size > 1) {
                            add(CustomAccessibilityAction("Next title") { userMoved = true; moveNow(1, 0f); interactionKey++; true })
                            add(CustomAccessibilityAction("Previous title") { userMoved = true; moveNow(-1, 0f); interactionKey++; true })
                            if (!calm) add(CustomAccessibilityAction(if (still) "Resume rotation" else "Pause rotation") {
                                toggleRotation()
                                true
                            })
                        }
                    }
                }
                .clickable { openPage(t) },
        ) {
            AnimatedContent(
                targetState = billboardKey(shown),
                modifier = Modifier.fillMaxSize(),
                transitionSpec = { VeraCardSwipe.change() },
                label = "card",
            ) { slot ->
                val s = VeraBillboard.steady(slides.firstOrNull { billboardKey(it) == slot } ?: seenTitles[slot] ?: shown, screen)
                Box(Modifier.fillMaxSize().veraSwipedCard(swipe, slot, this@AnimatedContent, calmNow)) {
                    AsyncImage(model = remember(s.id, s.poster, wide) { VeraBillboard.request(context, VeraBillboard.picture(s, wide), wide) }, contentDescription = null, contentScale = ContentScale.Crop, alignment = Alignment.TopCenter, modifier = Modifier.fillMaxSize())
                    // the picture ends in the card's colour, smooth 5-stop cinema scrim (drawn without recomposing)
                    Box(
                        Modifier.fillMaxSize().drawWithCache {
                            var lastEnd = Color.Unspecified
                            var cachedBrush: Brush? = null
                            onDrawBehind {
                                val shown = shownAnim.value
                                val end = lerp(if (shown.alpha > 0f) shown else VeraTokens.ObsidianGround, VeraTokens.ObsidianGround, 0.34f)
                                val brush = if (cachedBrush != null && end == lastEnd) cachedBrush!!
                                else (if (wide) Brush.horizontalGradient(
                                    0f to end.copy(alpha = 0.94f),
                                    0.28f to end.copy(alpha = 0.72f),
                                    0.48f to end.copy(alpha = 0.32f),
                                    0.66f to Color.Transparent,
                                )
                                else Brush.verticalGradient(
                                    0.36f to Color.Transparent,
                                    0.56f to end.copy(alpha = 0.20f),
                                    0.72f to end.copy(alpha = 0.56f),
                                    0.88f to end.copy(alpha = 0.86f),
                                    1f to end.copy(alpha = 0.96f),
                                )).also {
                                    cachedBrush = it
                                    lastEnd = end
                                }
                                drawRect(brush)
                            }
                        },
                    )
                    Box(Modifier.fillMaxSize().veraPosterWords(page)) {
                        CardWords(s, wide, steadyEnd, openPage, onPlay, Modifier.align(if (wide) Alignment.BottomStart else Alignment.BottomCenter))
                    }
                }
            }
            // Top right: which title of how many ("2 / 5", read as "Title 2 of 5", UX audit #1), then the Pause/Play
            // button (D5). The button hides when Android's "Remove animations" (calm) stops rotation, so it's never a
            // dead control; the page stays.
            Box(Modifier.fillMaxSize().veraPosterWords(page, part = 1)) { Row(Modifier.align(Alignment.TopEnd).padding(VeraSpace.xs), verticalAlignment = Alignment.CenterVertically) {
                billboardPage(pick.at, slides.size)?.let { page ->
                    Text(
                        "$page / ${slides.size}",
                        color = VeraTokens.TextSecondary,
                        style = MaterialTheme.typography.labelSmall,
                        modifier = Modifier.padding(VeraSpace.sm)
                            .clip(CardButtonShape).background(VeraTokens.GlassButton).padding(horizontal = VeraSpace.sm, vertical = VeraSpace.xs)
                            .semantics { contentDescription = "Title $page of ${slides.size}" },
                    )
                }
                if (slides.size > 1 && !calm) {
                    val view = LocalView.current
                    Box {
                        Box(
                            Modifier
                                .size(48.dp)
                                .veraPress(0.92f)
                                .semantics {
                                    role = Role.Button
                                    contentDescription = if (still) "Resume rotation" else "Pause rotation"
                                    stateDescription = when {
                                        heldStill -> "Paused"
                                        intervalZero && !sessionResume -> "Rotation off"
                                        else -> "Rotating"
                                    }
                                }
                                .combinedClickable(
                                    onClick = {
                                        VeraHaptics.tick(view)
                                        toggleRotation()
                                    },
                                    onLongClick = {
                                        VeraHaptics.press(view)
                                        stopMenuOpen = true
                                    },
                                    onLongClickLabel = "Billboard rotation options",
                                ),
                            contentAlignment = Alignment.Center,
                        ) {
                            Box(
                                Modifier
                                    .size(32.dp)
                                    .clip(CircleShape)
                                    .background(VeraTokens.CinemaGlass)
                                    .border(1.dp, VeraTokens.Hairline, CircleShape),
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(
                                    if (still) VeraUiIcons.Play else VeraUiIcons.Pause,
                                    contentDescription = null,
                                    tint = VeraTokens.TextSecondary,
                                    modifier = Modifier.size(16.dp),
                                )
                            }
                        }
                        DropdownMenu(
                            expanded = stopMenuOpen,
                            onDismissRequest = { stopMenuOpen = false },
                            containerColor = Dx.Surface,
                        ) {
                            DropdownMenuItem(
                                text = { Text(if (still) "Resume rotation" else "Pause for now", style = MaterialTheme.typography.bodyMedium, color = Dx.Text) },
                                onClick = {
                                    VeraHaptics.tick(view)
                                    stopMenuOpen = false
                                    toggleRotation()
                                },
                            )
                            if (!intervalZero) {
                                DropdownMenuItem(
                                    text = { Text("Stop rotating", style = MaterialTheme.typography.bodyMedium, color = Dx.Text) },
                                    onClick = {
                                        VeraHaptics.tick(view)
                                        stopMenuOpen = false
                                        onStopRotating {
                                            intervalZero = true
                                            sessionResume = false
                                            rotation = BillboardRotation.Auto
                                            interactionKey++
                                        }
                                    },
                                )
                            }
                            DropdownMenuItem(
                                text = { Text("Billboard settings…", style = MaterialTheme.typography.bodyMedium, color = Dx.Text) },
                                onClick = {
                                    VeraHaptics.tick(view)
                                    stopMenuOpen = false
                                    onOpenBillboardSettings()
                                },
                            )
                        }
                    }
                }
            } }
        }
    }
}

@Composable
private fun CardWords(t: Title, wide: Boolean, ground: Color, onOpen: (Title) -> Unit, onPlay: (Title) -> Unit, modifier: Modifier) {
    Column(
        modifier.fillMaxWidth(if (wide) 0.45f else 1f).padding(horizontal = VeraSpace.lg, vertical = VeraSpace.lg),
        horizontalAlignment = if (wide) Alignment.Start else Alignment.CenterHorizontally,
    ) {
        VeraBillboardTitle(t, VeraBillboard.picture(t, wide), ground, wide, Modifier.fillMaxWidth(if (wide) 1f else 0.74f).heightIn(max = 92.dp))
        if (t.genres.isNotEmpty()) {
            val shownGenres = t.genres.take(3)
            Spacer(Modifier.height(VeraSpace.md))
            // (the dots aren't read out: "Drama, Crime", REV 44; single ellipsized line stays clean at 2.0x font scale)
            Text(
                shownGenres.joinToString("  •  "),
                color = VeraTokens.TextPrimary,
                style = MaterialTheme.typography.bodySmall,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.semantics { contentDescription = shownGenres.joinToString(", ") },
            )
        }
        Spacer(Modifier.height(VeraSpace.lg))
        Row(Modifier.height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(VeraSpace.md)) {
            CardButton("Play", VeraUiIcons.Play, VeraTokens.LightSurface, VeraTokens.OnLight, Modifier.weight(1f).fillMaxHeight()) { onPlay(t) }
            CardButton("More Info", VeraUiIcons.Info, VeraTokens.GlassButton, Dx.Text, Modifier.weight(1f).fillMaxHeight()) { onOpen(t) }
        }
    }
}

private val BillboardShape = RoundedCornerShape(VeraRadius.Hero)
private val CardButtonShape = RoundedCornerShape(VeraRadius.Small)

@Composable
private fun CardButton(label: String, icon: androidx.compose.ui.graphics.vector.ImageVector, fill: Color, ink: Color, modifier: Modifier, onClick: () -> Unit) {
    val view = LocalView.current
    val btnShape = CardButtonShape
    Row(
        modifier
            // (grows with the font size: 44 dp at most sizes, taller at 2.0x, UX audit #14)
            .heightIn(min = 44.dp)
            .veraPress(0.96f)
            .clip(btnShape)
            .background(fill)
            .then(if (fill == VeraTokens.GlassButton) Modifier.border(1.dp, veraCinemaRimBrush, btnShape) else Modifier)
            .clickable {
                VeraHaptics.press(view)
                onClick()
            }
            .padding(horizontal = VeraSpace.sm, vertical = VeraSpace.sm),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, tint = ink, modifier = Modifier.size(24.dp))
        Spacer(Modifier.width(VeraSpace.sm))
        Text(label, color = ink, style = MaterialTheme.typography.labelLarge, maxLines = 2, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
    }
}
