package com.notdxbi.dxbi.tv.phone.ui.story

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.pm.ActivityInfo
import android.graphics.Bitmap
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameMillis
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.min
import androidx.core.view.WindowCompat
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.net.veraNet
import com.notdxbi.dxbi.tv.phone.text
import com.notdxbi.dxbi.tv.phone.ui.StatsClock
import com.notdxbi.dxbi.tv.phone.ui.Story
import com.notdxbi.dxbi.tv.phone.ui.StoryAnswer
import com.notdxbi.dxbi.tv.phone.ui.StoryPlace
import com.notdxbi.dxbi.tv.phone.ui.StorySlide
import com.notdxbi.dxbi.tv.phone.ui.StoryWords
import com.notdxbi.dxbi.tv.phone.ui.search.VeraBioMemory
import com.notdxbi.dxbi.tv.phone.ui.settings.SettingSheet
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiCoversScreen
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons
import com.notdxbi.dxbi.tv.phone.ui.stats.StatsMenuRow
import com.notdxbi.dxbi.tv.phone.ui.stats.rememberStatsClock
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

/** The first slide's ground, also the card's on Your stats */
internal val StoryRed = Color(0xFFBC4833)

/** Of the screen's width, from the left: a tap there goes back */
private const val BACK_PART = .29f
/** A photo that hasn't come by then: the slide has the person's first title, or their initials */
private const val PHOTOS_MS = 3_000L
/** The same for the pictures the colours come from: the slide keeps its own */
private const val LOOKS_MS = 2_500L

private enum class StoryUse { SHARE, KEEP }

/** A story with what it needs before its first slide */
private class StoryReady(val story: Story, val pics: StoryPics, val photos: Map<String, String>, val looks: Map<StorySlide, StoryLook>)

/**
 * The December story: a year in slides (StoryPlace has its rules, StoryScene plays them). A tap goes on, one at the left goes
 * back, and holding one offers to share it or to keep it as a picture.
 */
@Composable
internal fun StoryScreen(stremio: Stremio, year: Int, onClose: () -> Unit) {
    val context = LocalContext.current
    var ready by remember { mutableStateOf<StoryReady?>(null) }
    val close by rememberUpdatedState(onClose)
    // (after Android closed the app the profile isn't known at once, and a story is one profile's only)
    val viewer = stremio.viewer.collectAsState().value?.id
    LaunchedEffect(year, viewer) {
        ready = null
        storyForget(context)
        val answer = stremio.veraStatsStory(JSONObject().put("year", year).toString(), viewer)
        val story = withContext(Dispatchers.Default) { StoryAnswer.of(answer) }
        if (story == null) {
            VeraNotice.say(context, "Your year didn't load. Try again in a moment.")
            close()
        } else {
            val pics = StoryPics(context.applicationContext)
            // (this one's own scope: a picture that is late still comes, for the slides)
            val looks = async { storyLooks(this@LaunchedEffect, story, pics) }
            ready = StoryReady(story, pics, storyPhotos(context, stremio, story), looks.await())
        }
    }
    StoryUpright()
    LumiCoversScreen()
    val got = ready
    if (got == null) Box(Modifier.fillMaxSize().background(StoryRed)) {
        StoryCross(Color(CREAM), Modifier.align(Alignment.TopEnd).padding(top = storyInsets().calculateTopPadding() + 14.dp), onClose)
    } else StoryPages(got, onClose)
}

/** (the diary only has their names: the photos are TMDB's) */
private suspend fun storyPhotos(context: Context, stremio: Stremio, story: Story): Map<String, String> {
    if (!veraNet(context).tmdb.keyed) return emptyMap()
    val photos = HashMap<String, String>()
    withTimeoutOrNull(PHOTOS_MS) {
        story.slides.mapNotNull { (it as? StorySlide.Actor)?.name ?: (it as? StorySlide.Director)?.name }.map { name ->
            launch {
                val key = "p|0|$name"
                VeraBioMemory.ask(key) { stremio.veraPersonInfo(null, name) }
                VeraBioMemory.info[key]?.text("photo")?.let { photos[name] = it }
            }
        }.joinAll()
    }
    return photos.toMap()
}

private suspend fun storyLooks(scope: CoroutineScope, story: Story, pics: StoryPics): Map<StorySlide, StoryLook> {
    val posters = story.slides.flatMap(::storyArtwork).distinctBy { it.id }.associateWith(pics::poster)
    pics.start(scope)
    withTimeoutOrNull(LOOKS_MS) { posters.values.forEach { it?.wait() } }
    return withContext(Dispatchers.Default) {
        val found = posters.mapValues { (_, pic) -> pic?.bitmap?.let { p -> pictureHues(IntArray(p.width * p.height).also { p.getPixels(it, 0, p.width, 0, 0, p.width, p.height) }) } }
        storyLooks(story.slides) { found[it] }
    }
}

@Composable
private fun storyInsets() = WindowInsets.safeDrawing.asPaddingValues()

private tailrec fun Context.activity(): Activity? = this as? Activity ?: (this as? ContextWrapper)?.baseContext?.activity()

/** (the slides are made for a phone held upright; a tablet has room for one either way) */
@Composable
private fun StoryUpright() {
    val activity = LocalContext.current.activity() ?: return
    val phone = LocalConfiguration.current.smallestScreenWidthDp < 600
    DisposableEffect(activity, phone) {
        val before = activity.requestedOrientation
        if (phone) activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        onDispose { if (phone) activity.requestedOrientation = before }
    }
}

/** The clock and the battery in the slide's ink */
@Composable
private fun StoryBarInk(dark: Boolean) {
    val window = LocalContext.current.activity()?.window ?: return
    val bars = remember(window) { WindowCompat.getInsetsController(window, window.decorView) }
    SideEffect {
        bars.isAppearanceLightStatusBars = dark
        bars.isAppearanceLightNavigationBars = dark
    }
    DisposableEffect(bars) {
        onDispose {
            bars.isAppearanceLightStatusBars = false
            bars.isAppearanceLightNavigationBars = false
        }
    }
}

private val PlaceSaver = Saver<StoryPlace, Int>({ it.at }, { StoryPlace(it) })

@Composable
private fun StoryPages(ready: StoryReady, onClose: () -> Unit) {
    val context = LocalContext.current
    val story = ready.story
    val slides = story.slides
    var place by rememberSaveable(stateSaver = PlaceSaver) { mutableStateOf(StoryPlace()) }
    val at = place.slides(slides.size).at
    val clock = rememberStatsClock()
    var use by remember { mutableStateOf(StoryUse.SHARE) }
    var ink by remember { mutableStateOf<StoryInk?>(null) }
    val close by rememberUpdatedState(onClose)
    LaunchedEffect(place.closed) { if (place.closed) close() }
    val insets = storyInsets()
    val side = LocalLayoutDirection.current
    val text = ink?.text ?: CREAM
    BoxWithConstraints(Modifier.fillMaxSize().background(Color(0xFF09090B))) {
        // (a tablet, or a phone unfolded: a phone's shape in the middle)
        val wide = maxWidth > maxHeight * .62f
        StoryBarInk(!storyLight(text) && !wide)
        val top = insets.calculateTopPadding()
        val under = insets.calculateBottomPadding()
        val stage = if (!wide) Modifier.fillMaxSize() else {
            val tall = maxHeight - top - under
            Modifier.align(Alignment.Center).padding(top = top, bottom = under)
                .size(min(tall * (STORY_W / STORY_H), maxWidth - insets.calculateLeftPadding(side) - insets.calculateRightPadding(side)), tall).clip(RoundedCornerShape(20.dp))
        }
        Box(stage) {
            StoryCanvas(
                ready, clock, at, if (wide) 0.dp else top, if (wide) 0.dp else under, onInk = { ink = it }, onPlace = { place = it(place) },
            )
            StoryHead(at, slides.size, Color(text), if (wide) 14.dp else top + 6.dp, onClose)
        }
    }
    place.making?.let { i ->
        val lumi = VeraLook.lumiAppearance.value
        LaunchedEffect(i) {
            val slide = slides[i.coerceAtMost(slides.size - 1)]
            storyUse(context, use, "Vera ${story.year} ${i + 1}") { storyPicture(context, story, slide, clock, ready.pics, lumi, ready.photos, ready.looks) }
            place = place.made()
        }
    }
    if (place.menu) StoryMenu(onDismiss = { place = place.shut() }) {
        use = it
        place = place.pick()
    }
}

/** Slide [at], playing. TalkBack reads it as one thing, and does with it what a finger can */
@Composable
private fun BoxScope.StoryCanvas(
    ready: StoryReady, clock: StatsClock, at: Int, top: Dp, under: Dp, onInk: (StoryInk) -> Unit, onPlace: ((StoryPlace) -> StoryPlace) -> Unit,
) {
    val context = LocalContext.current
    val view = LocalView.current
    val slides = ready.story.slides
    val calm = VeraCalm.current()
    val own = VeraLook.lumiAppearance.value
    val density = LocalDensity.current
    val ink by rememberUpdatedState(onInk)
    BoxWithConstraints(Modifier.matchParentSize()) {
        val width = constraints.maxWidth.toFloat()
        val height = constraints.maxHeight.toFloat()
        val scope = rememberCoroutineScope()
        // (the scene keeps the usual bars' room free: only what's more than that makes it smaller)
        val stage = with(density) { StoryStage(width, height, (top - 24.dp).coerceAtLeast(0.dp).toPx(), (under - 24.dp).coerceAtLeast(0.dp).toPx()) }
        val made by produceState<StoryScene?>(null, ready, width, height, top, under, calm, clock.hours24, density.fontScale) {
            value = withContext(Dispatchers.Default) {
                val parts = StoryParts(ready.story, clock, stage, StoryPen(context), ready.pics, own, ready.photos, ready.looks, density.fontScale.coerceIn(1f, 1.2f))
                StoryScene(slides.map { storyArt(parts, it) }, calm)
            }
            ready.pics.start(scope)
        }
        val now = remember { mutableLongStateOf(0L) }
        var tap by remember { mutableStateOf<Offset?>(null) }
        val scene = made
        LaunchedEffect(scene) {
            if (scene == null) return@LaunchedEffect
            var last: StoryInk? = null
            while (true) {
                now.longValue = withFrameMillis { it }
                if (scene.at >= 0) scene.inkAt(now.longValue).let { if (it !== last) { last = it; ink(it) } }
            }
        }
        val words = remember(ready, clock.hours24) { slides.map { StoryWords.of(it, ready.story, clock).spoken } }
        Box(
            Modifier.fillMaxSize().background(StoryRed)
                .drawBehind {
                    val time = now.longValue
                    if (scene == null || time == 0L) return@drawBehind
                    if (scene.at != at) scene.show(at, time, tap?.x, tap?.y)
                    drawIntoCanvas { scene.draw(it.nativeCanvas, time) }
                }
                .pointerInput(slides) {
                    detectTapGestures(
                        onLongPress = { VeraHaptics.hold(view); onPlace { place -> place.hold() } },
                        onTap = {
                            tap = it
                            onPlace { place -> if (it.x < size.width * BACK_PART) place.back() else place.next(slides.size) }
                        },
                    )
                }
                .semantics(mergeDescendants = true) {
                    contentDescription = "Slide ${at + 1} of ${slides.size}. ${words[at]}"
                    liveRegion = LiveRegionMode.Polite
                    onClick(if (at == slides.size - 1) "Close" else "Next slide") { onPlace { it.next(slides.size) }; true }
                    onLongClick("Share or download") { onPlace { it.hold() }; true }
                    customActions = listOf(CustomAccessibilityAction("Previous slide") { onPlace { it.back() }; true })
                },
        )
    }
}

private suspend fun storyUse(context: Context, use: StoryUse, name: String, make: suspend () -> Bitmap) {
    val what = if (use == StoryUse.SHARE) "share" else "save"
    try {
        val picture = make()
        if (use == StoryUse.SHARE) storyShare(context, picture, name)
        else {
            storyKeep(context, picture, name)
            VeraNotice.say(context, "Saved to Photos")
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        android.util.Log.w("VeraStory", "couldn't $what the slide", e)
        VeraNotice.say(context, "Vera couldn't $what it. Try again in a moment.")
    }
}

/** One bar for each slide, up to the one that shows, and the cross */
@Composable
private fun BoxScope.StoryHead(at: Int, slides: Int, ink: Color, top: Dp, onClose: () -> Unit) {
    Row(Modifier.align(Alignment.TopStart).padding(top = top).padding(horizontal = VeraSpace.lg).fillMaxWidth(), Arrangement.spacedBy(VeraSpace.xs)) {
        repeat(slides) { Box(Modifier.weight(1f).height(3.dp).clip(RoundedCornerShape(2.dp)).background(ink.copy(alpha = if (it <= at) 1f else .28f))) }
    }
    StoryCross(ink, Modifier.align(Alignment.TopEnd).padding(top = top + VeraSpace.sm), onClose)
}

@Composable
private fun StoryCross(ink: Color, modifier: Modifier, onClose: () -> Unit) =
    IconButton(onClose, modifier.padding(end = VeraSpace.sm).size(VeraSize.touch)) { Icon(VeraUiIcons.Close, contentDescription = "Close", tint = ink) }

@Composable
private fun StoryMenu(onDismiss: () -> Unit, onPick: (StoryUse) -> Unit) {
    val context = LocalContext.current
    // (it happens once the sheet is gone: a message would be under it)
    var picked by remember { mutableStateOf<StoryUse?>(null) }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { yes ->
        if (yes) picked = StoryUse.KEEP else {
            onDismiss()
            VeraNotice.say(context, "Vera needs your permission to save pictures on this phone.")
        }
    }
    SettingSheet(onDismiss = { picked?.let(onPick) ?: onDismiss() }, closing = picked != null) {
        Column(Modifier.padding(horizontal = VeraSpace.gutter)) {
            StatsMenuRow(VeraUiIcons.Share, "Share", tall = 56.dp) { if (picked == null) picked = StoryUse.SHARE }
            StatsMenuRow(VeraUiIcons.Download, "Download", tall = 56.dp) {
                if (picked == null) { if (storyMayKeep(context)) picked = StoryUse.KEEP else ask.launch(Manifest.permission.WRITE_EXTERNAL_STORAGE) }
            }
        }
    }
}
