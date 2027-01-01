package com.notdxbi.dxbi.tv.phone.ui.detail

// Vera: media detail page on the phone (replaces both portrait and landscape layouts
// of dx.bi's DetailScreen). VeraSeriesPage shares this shell for Hero, dual ambient backdrop,
// Large clearLogo, scores, Play/Restart CTA, 5-circle action bar, More/Reviews/About sheets,
// Network/Production pills, Cast & Crew, Trailers & Extras, More Like This, and landscape split pane.

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.animation.Crossfade
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import com.notdxbi.dxbi.tv.phone.ui.veraUniqueKeys
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import com.notdxbi.dxbi.tv.phone.Details
import com.notdxbi.dxbi.tv.phone.Score
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.Art
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.Gutter
import com.notdxbi.dxbi.tv.phone.ui.VeraPosterCaption
import com.notdxbi.dxbi.tv.phone.ui.airDate
import com.notdxbi.dxbi.tv.phone.ui.search.VeraTypeTabs
import com.notdxbi.dxbi.tv.phone.ui.search.veraBrandGrid
import com.notdxbi.dxbi.tv.phone.ui.search.veraPersonGrid
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHold
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHoldBox
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHoldScrolls
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHomeHeld
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCinemaArc
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraReachFailure
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSheetHandle
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSnackbarHost
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTabPager
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTitleHold
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.rememberVeraTabPager
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPosterWidth
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.shared.veraShown
import com.notdxbi.dxbi.tv.phone.ui.shared.veraTabStill
import com.notdxbi.dxbi.tv.phone.ui.veraPosterPlaceholder
import com.notdxbi.dxbi.tv.phone.ui.veraCaptionLines
import com.notdxbi.dxbi.tv.ranking.VeraTitleMetadata
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

/**
 * A series page's Cast & Crew waits for its seasons while the episodes are still on the way: the cast can come
 * first (Vera's own lookup), and the seasons shelf then landed above it, swapping "Cast & Crew" for "N Seasons"
 * at the bottom of the first screen. Not for a failed or finished load, nor once any season is known.
 */
internal fun veraSeriesCastWaits(isSeries: Boolean, details: Details?): Boolean =
    isSeries && (details == null || details.state == com.notdxbi.dxbi.tv.phone.Load.Loading) && details?.seasons.isNullOrEmpty()

@OptIn(ExperimentalLayoutApi::class, ExperimentalFoundationApi::class, ExperimentalMaterial3Api::class)
@Composable
internal fun VeraFilmPage(
    logos: VeraPageLogos,
    stremio: Stremio,
    title: Title,
    details: Details?,
    scores: List<Score>,
    listState: LazyListState,
    download: VeraFilmDownload,
    reviewsOpen: Boolean,
    onReviews: () -> Unit,
    onPlay: () -> Unit,
    onRestart: () -> Unit = onPlay,
    onStreams: () -> Unit,
    onSearch: (String) -> Unit,
    onOpenSearchGrid: (JSONObject) -> Unit = {},
    metaExtra: String? = null,
    playLabel: String? = null,
    resumingNow: Boolean? = null,
    resumeProgress: Float = 0f,
    showDownload: Boolean = true,
    /** Series starter poster shelf (shown when seriesExpanded == false) */
    seasonsShelf: (LazyListScope.(Map<Int, String>) -> Unit)? = null,
    /** Whether a series has expanded a season inline into the 2 swipeable tabs */
    seriesExpanded: Boolean = false,
    /** Episodes tab body when seriesExpanded == true */
    episodes: (LazyListScope.(Modifier) -> Unit)? = null,
    onOpen: (Title) -> Unit = {},
    wide: Boolean = false,
    paneStreams: Boolean = false,
    onCloseStreams: (() -> Unit)? = null,
    streamsPane: (@Composable () -> Unit)? = null,
    /** Play was tapped and its saved route is being looked up (DetailScreen's resumeLookup, up to 2.5 s): a spinner */
    playBusy: Boolean = false,
    /** What the addons found for the film or the episode picked: it suppresses or refines the release tag and "Coming ..." in Play's place */
    streamState: VeraTitleMetadata.StreamState = VeraTitleMetadata.StreamState.PENDING,
    /** Reports the computed movie release badge back to DetailScreen (for StreamPicker's empty/CAM-only note) */
    onReleaseBadge: (VeraTitleMetadata.ReleaseBadge?) -> Unit = {},
    /** Reports the currently visible portrait scroll state so DetailScreen's top bar tracks either Series tab */
    onActiveListState: ((LazyListState) -> Unit)? = null,
    /** Main quest #24: neither the core nor Vera's own lookup answered (DetailAnswer.shows): the hero fades, the reach block replaces the rest */
    failed: Boolean = false,
    /** Try again is still waiting for the new answer (DetailAnswer.retryHolds): the page stays hero-only, the block gone */
    failHeld: Boolean = false,
    onRetryDetails: () -> Unit = {},
    /** The reach block's second button (DetailAnswer.second) and what it does */
    failSecond: DetailAnswer.Second = DetailAnswer.Second.Downloads,
    onFailSecond: () -> Unit = {},
    /** IMDb, RT and MC have answered (or given up): with About, the ratings line fills in one crossfade (D9) */
    scoresAnswered: Boolean = true,
    reviews: @Composable () -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val snack = remember { SnackbarHostState() }
    val calm = VeraCalm.current()
    val showPosterLabels by VeraLook.posterLabels
    val viewer by stremio.viewer.collectAsState()
    val viewerId = viewer?.id
    val viewerKids = viewer?.kids == true
    val continueWatching by stremio.continueWatching.collectAsState()
    LaunchedEffect(viewerId) { snack.currentSnackbarData?.dismiss() }
    val hideSeq = remember(viewerId) { intArrayOf(0) }
    var about by remember(title.type, title.id) { mutableStateOf(VeraAboutCache[title.type, title.id]) }
    var aboutLoaded by remember(title.type, title.id) { mutableStateOf(about != null) }
    // (#24: About is asked again when a retry starts, and once more if the page comes back still without it, so the
    // page that comes back picks its hero and fills its ratings as a normal open would)
    var aboutAsk by remember(title.type, title.id) { mutableStateOf(0) }
    LaunchedEffect(failHeld) {
        if (failHeld && about == null) {
            aboutLoaded = false
            aboutAsk++
        }
    }
    LaunchedEffect(title.type, title.id, aboutAsk) {
        val main = this
        var appliedEarly = false
        val ans = try {
            stremio.veraAbout(title.type, title.id) { early ->
                main.launch {
                    if (about == null) VeraAbout.from(early)?.let {
                        about = it
                        appliedEarly = true
                    }
                }
            }
        } catch (ce: CancellationException) {
            throw ce
        } catch (_: Exception) {
            null // (best-effort: a bad key or answer leaves About as it was, never a crash)
        }
        val finalAbout = VeraAbout.from(ans)
        if (finalAbout != null) {
            if (ans?.optBoolean("withoutTmdb") != true) VeraAboutCache[title.type, title.id] = finalAbout
            about = finalAbout
        } else if (appliedEarly) {
            about = null
        }
        aboutLoaded = true
    }
    // D9: the ratings line is reserved from the first frame and fills in once, when About and the scores have both
    // answered, or when RatingsReveal.WAIT_MS is over (never twice: it stays filled)
    // (#24: the failed page shows no ratings line, so the page that comes back starts this again from its own first frame)
    var ratingsShown by remember(title.type, title.id, failed) { mutableStateOf(RatingsReveal.revealed(aboutLoaded, scoresAnswered, 0L)) }
    LaunchedEffect(title.type, title.id, failed) {
        if (failed) return@LaunchedEffect
        delay(RatingsReveal.WAIT_MS)
        ratingsShown = true
    }
    LaunchedEffect(aboutLoaded, scoresAnswered) {
        if (RatingsReveal.revealed(aboutLoaded, scoresAnswered, 0L)) ratingsShown = true
    }
    // #24: the hero's details step back while the reach block shows (legible, secondary)
    val detailsAlpha by animateFloatAsState(
        if (failed) VeraTokens.DetailsFaded else 1f,
        tween(if (calm) VeraMotion.Dur.Calm else VeraMotion.Dur.Ui),
        label = "detailsFaded",
    )
    // More Like This and the videos (null while they come; keyed per viewer & kids state, retries transient unsettle)
    var more by remember(viewerId, viewerKids, title.type, title.id) { mutableStateOf<VeraMore?>(null) }
    LaunchedEffect(viewerId, viewerKids, title.type, title.id) {
        val who = viewerId
        val ans = try {
            stremio.veraMore(who, title.type, title.id)
        } catch (ce: CancellationException) {
            throw ce
        } catch (_: Exception) {
            null // (e.g. OkHttp's IllegalArgumentException for a TMDB key with a non-ASCII character)
        }
        if (stremio.viewer.value?.id != who || (stremio.viewer.value?.kids == true) != viewerKids) return@LaunchedEffect
        if (ans != null) more = VeraMore.from(ans)
    }
    // The videos come on their own too: More Like This can take seconds longer
    var quickVideos by remember(viewerId, viewerKids, title.type, title.id) { mutableStateOf<List<VeraVideo>>(emptyList()) }
    LaunchedEffect(viewerId, viewerKids, title.type, title.id) {
        val who = viewerId
        val ans = try {
            stremio.veraVideos(who, title.type, title.id)
        } catch (ce: CancellationException) {
            throw ce
        } catch (_: Exception) {
            null // (as above; veraMore still brings the videos)
        }
        if (stremio.viewer.value?.id != who || (stremio.viewer.value?.kids == true) != viewerKids) return@LaunchedEffect
        if (ans != null) quickVideos = ans.map { VeraVideo(it.key, it.name, it.type) }
    }

    val isSeries = episodes != null
    val castWaits = veraSeriesCastWaits(isSeries, details)
    val tabs = remember { listOf("Episodes", "Cast, Extras & More") }
    var tab by rememberSaveable(title.type, title.id) { mutableStateOf("Episodes") }
    // When a season is just expanded from the shelf, ensure the Episodes tab is active. Coming back to a page
    // whose season was already open keeps the tab the user left on.
    var wasExpanded by remember(title.type, title.id) { mutableStateOf(seriesExpanded) }
    LaunchedEffect(seriesExpanded) {
        if (seriesExpanded && !wasExpanded) tab = "Episodes"
        wasExpanded = seriesExpanded
    }

    var moreSheet by rememberSaveable(title.id) { mutableStateOf(false) }
    var aboutSheet by rememberSaveable(title.id) { mutableStateOf(false) }
    var likeHeld by remember(viewerId, title.id) { mutableStateOf<VeraHomeHeld?>(null) }
    val likeGone = remember(viewerId, title.id) { mutableStateListOf<String>() }

    fun openPerson(p: VeraPerson, roleLabel: String = "Cast & Crew") {
        onOpenSearchGrid(veraPersonGrid(p.id, p.name, roleLabel, p.photo))
    }
    fun openBrand(b: VeraBrandItem) {
        onOpenSearchGrid(veraBrandGrid(b.kind, b.id, b.name, b.logo, b.country))
    }

    // Undo snackbar helper (always Short duration per REV 59, guarded on originating profile)
    fun say(who: String?, text: String, undo: () -> Unit) {
        scope.launch {
            snack.currentSnackbarData?.dismiss()
            if (snack.showSnackbar(text, actionLabel = "Undo", withDismissAction = false, duration = SnackbarDuration.Short) == SnackbarResult.ActionPerformed && stremio.viewer.value?.id == who) undo()
        }
    }
    fun youtube(key: String) {
        val clean = key.trim()
        if (clean.isEmpty()) return
        stremio.veraNoteSignal(stremio.viewer.value?.id, "trailer", title.type, title.id, title.name)
        runCatching {
            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://www.youtube.com/watch?v=${Uri.encode(clean)}")))
        }
    }

    var previewInList by remember(title.type, title.id) { mutableStateOf(title.inLibrary) }
    SideEffect { if (details == null && previewInList != title.inLibrary) previewInList = title.inLibrary }
    val inList = when {
        details == null -> title.inLibrary
        details.inLibraryKnown -> details.title?.inLibrary ?: previewInList
        else -> (details.title?.inLibrary == true) || previewInList
    }
    val watched = details?.title?.watched ?: title.watched
    val ready = details?.state == com.notdxbi.dxbi.tv.phone.Load.Ready
    val coreReady = ready && details?.coreReady == true
    val finished = coreReady && (watched || (isSeries && details?.videos?.any { it.watched } == true))
    val moreList = rememberSaveable(title.type, title.id, saver = LazyListState.Saver) { LazyListState() }
    var storyExpanded by rememberSaveable(title.type, title.id) { mutableStateOf(false) }
    val activeList = if (isSeries && seriesExpanded && !wide && tab != "Episodes") moreList else listState
    LaunchedEffect(activeList) { onActiveListState?.invoke(activeList) }
    val rating = rememberRatingVisit(stremio, title, viewerId?.takeUnless { viewerKids }, finished, activeList)
    if (rating != null) {
        RatingEffects(rating)
        LaunchedEffect(rating, rating.failed) {
            if (rating.failed && rating.saved != null) {
                snack.showSnackbar("Couldn’t save rating. Try again.", duration = SnackbarDuration.Short)
            }
        }
    }
    val vera = details?.vera
    val knownContinue = remember(continueWatching, title.id) {
        continueWatching.firstOrNull { it.title.id == title.id && (it.progress > 0f || it.videoId != null) }
    }
    val movieResuming = !isSeries && ((details?.resumeMs ?: 0L) > 0 || (knownContinue != null && knownContinue.progress > 0f))
    val isResuming = resumingNow ?: movieResuming
    val effectiveResumeProgress = if (resumeProgress > 0f) resumeProgress
    else if (!isSeries && details != null && details.durationMs > 0 && details.resumeMs > 0) (details.resumeMs.toFloat() / details.durationMs).coerceIn(0f, 1f)
    else knownContinue?.progress ?: 0f
    val movieLeftText = if (!isSeries && details != null && details.durationMs > 0 && details.resumeMs > 0) {
        val mins = ((details.durationMs - details.resumeMs) / 60000).coerceAtLeast(1)
        if (mins >= 60) "${mins / 60}h ${mins % 60}m left" else "${mins}m left"
    } else null
    val effectivePlayLabel = playLabel ?: if (movieResuming) {
        if (movieLeftText != null) "Resume · $movieLeftText" else "Resume"
    } else if (finished && !isSeries) "Watch again" else "Play"

    val bottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    val cast = remember(about, details) {
        about?.cast?.takeIf { it.isNotEmpty() } ?: details?.cast.orEmpty().map { VeraPerson(it, null, null) }.distinctBy { VeraAbout.personKey(it) }
    }
    val pageLogo = rememberVeraPageLogo(logos, title, logos.offer(about?.logo, aboutLoaded, title.logo))
    val videos = remember(quickVideos, more, title.trailer) {
        quickVideos.ifEmpty { more?.videos.orEmpty() }.takeIf { it.isNotEmpty() } ?: title.trailer?.let { listOf(VeraVideo(it, "Trailer", "Trailer")) }.orEmpty()
    }

    // Creators / Directors clickable credit line
    val makerPeople: List<VeraPerson> = remember(title.type, about, details) {
        if (title.type == "series") {
            about?.creatorItems?.takeIf { it.isNotEmpty() } ?: about?.creators.orEmpty().map { VeraPerson(it, "Creator", null) }
        } else {
            about?.directorItems?.takeIf { it.isNotEmpty() } ?: details?.directors.orEmpty().map { VeraPerson(it, "Director", null) }
        }
    }
    val makerPrefix = if (title.type == "series") "Created by " else "Directed by "

    // Network (Series), Studio (anime series) or Production (Movie) pills
    val brandsHeaded = remember(about, title.type) {
        about?.brands(title.type) ?: ((if (title.type == "series") "Network" else "Production") to emptyList())
    }
    val brands: List<VeraBrandItem> = brandsHeaded.second
    val brandHeading = brandsHeaded.first
    // D9: nothing below the hero moves after the first frame. The maker line and the Production/Network row are
    // reserved while their answers may still come, and once shown they keep their space until the page is left.
    val makerPending = !aboutLoaded || (title.type != "series" && details?.state != com.notdxbi.dxbi.tv.phone.Load.Ready && about?.directorItems.isNullOrEmpty())
    var makerHeld by remember(title.type, title.id) { mutableStateOf(false) }
    val makerShown = makerHeld || makerPeople.isNotEmpty() || makerPending
    // (latched in the same frame: a LaunchedEffect keyed on the flag is cancelled if About lands before it runs)
    SideEffect { if (makerShown) makerHeld = true }
    var brandsHeld by remember(title.type, title.id) { mutableStateOf(false) }
    val brandsShown = brandsHeld || brands.isNotEmpty() || !aboutLoaded
    SideEffect { if (brandsShown) brandsHeld = true }
    // (D9: the story's lines are held from the first frame while the details are on their way, as tiles; once the
    // block is there it stays, so the "Directed by" line inside it never goes)
    val storyPending = title.description == null && !failed &&
        details?.let { it.state == com.notdxbi.dxbi.tv.phone.Load.Ready && it.title != null } != true
    var storyHeld by remember(title.type, title.id) { mutableStateOf(false) }
    val storyShown = !failed && (storyHeld || title.description != null || storyPending)
    SideEffect { if (storyShown) storyHeld = true }
    var storyTiled by remember(title.type, title.id) { mutableStateOf(false) }
    SideEffect { if (storyPending && title.description == null) storyTiled = true }

    // (a page left open over midnight: what comes out then has Play again)
    val today by androidx.compose.runtime.produceState(VeraTitleMetadata.todayIsoUtc()) {
        while (true) {
            delay(86_400_000L - System.currentTimeMillis() % 86_400_000L + 1_000L)
            value = VeraTitleMetadata.todayIsoUtc()
        }
    }
    val releaseBadge = remember(today, title.type, about?.release, streamState) {
        if (title.type != "movie") null
        else {
            val verdict = VeraTitleMetadata.classifyMovieRelease(about?.release, streamState = streamState)
            VeraTitleMetadata.formatReleaseBadge(verdict)
        }
    }
    LaunchedEffect(releaseBadge) { onReleaseBadge(releaseBadge) }
    val savedCopy = download.item?.done == true
    val coming = remember(today, details, about?.release, about?.released, about?.status, streamState, ready, finished, isResuming, knownContinue, savedCopy) {
        if (!ready || details == null) null
        else VeraTitleMetadata.comingWhen(
            type = title.type,
            status = details.status ?: about?.status?.takeIf { isSeries },
            released = details.released ?: about?.released,
            year = details.title?.year ?: title.year,
            episodes = details.videos.map { VeraTitleMetadata.EpisodeFact(it.season, it.released, it.upcoming) },
            release = about?.release,
            streamState = streamState,
            started = finished || isResuming || knownContinue != null || savedCopy || details.videos.any { it.watched || (it.progress ?: 0f) > 0f },
        )?.let { VeraTitleMetadata.comingLabel(it) }
    }

    val facts = remember(title.type, about, details) {
        listOfNotNull(
            about?.creators?.takeIf { title.type == "series" && it.isNotEmpty() }?.let { "Created by" to it.joinToString(", ") },
            about?.status?.takeIf { title.type == "series" }?.let { "Status" to it },
            details?.directors?.takeIf { title.type != "series" && it.isNotEmpty() }?.let { (if (it.size > 1) "Directors" else "Director") to it.joinToString(", ") },
            about?.writers?.takeIf { title.type != "series" && it.isNotEmpty() }?.let { (if (it.size > 1) "Writers" else "Writer") to it.joinToString(", ") },
            about?.released?.let { r -> airDate(r)?.let { (if (title.type == "series") "First aired" else "Released") to it } },
            about?.release?.onlineDate?.takeIf { od ->
                title.type == "movie" && run {
                    val today = VeraTitleMetadata.parseIsoDays(VeraTitleMetadata.todayIsoUtc())
                    val odDays = VeraTitleMetadata.parseIsoDays(od)
                    today != null && odDays != null && today - odDays <= 180L
                }
            }?.let { od ->
                VeraTitleMetadata.formatLongReleaseDate(od).takeIf { it.isNotEmpty() }?.let { "Digital release" to it }
            },
            about?.country?.let { "Country" to it },
            about?.awards?.let { "Awards" to it },
        )
    }

    // Frame-0 visibility: render at once for adults; hold Kids or unresolved viewer until verdict arrives
    val holdForKids = viewer?.kids == true && details?.vera == null
    val pageAlpha by animateFloatAsState(if (holdForKids) 0f else 1f, tween(if (calm) 0 else VeraMotion.Dur.Ui), label = "page")
    // (Vera: not while the profile is still unknown: the page stayed invisible for good when phone.viewers failed)
    val contentAlpha = pageAlpha
    var graceDone by remember(title.id) { mutableStateOf(ready) }
    LaunchedEffect(title.id, ready) {
        if (!ready) delay(300)
        graceDone = true
    }
    val playLabelReady = ready || (if (isSeries) playLabel != null else movieResuming) || graceDone
    val playLabelAlpha by animateFloatAsState(if (playLabelReady) 1f else 0f, tween(if (calm) 0 else VeraMotion.Dur.Exit), label = "playLabel")

    // The hero's frame is chosen as the page opens and kept: late metadata never moves the controls (VeraHero.kt).
    // (#24: chosen again in the frame the page comes back from the failed state, which had nothing below the hero)
    val usePortrait = remember(title.type, title.id, wide, failed) {
        veraHeroPortrait(wide, title.wide, title.poster, title.background, about)
    }
    var failedArt by remember(title.type, title.id, wide) { mutableStateOf(emptySet<String>()) }
    // (#24: the picture and logo that failed while the details couldn't load are asked again once they do)
    var wasFailed by remember(title.type, title.id) { mutableStateOf(false) }
    SideEffect {
        if (failed) wasFailed = true
        else if (wasFailed) {
            wasFailed = false
            failedArt = emptySet()
            logos.failed = emptySet()
            if (about == null && aboutLoaded) {
                aboutLoaded = false
                aboutAsk++
            }
        }
    }
    // Tall: About's chosen textless poster, falling back to title artwork only if no candidate can be shown.
    // Short: the backdrop.
    val heroCard = com.notdxbi.dxbi.tv.phone.ui.veraGridPoster(title.poster ?: title.art) ?: (title.poster ?: title.art)
    val heroKey = VeraHeroPick.key(title.type, title.id, heroCard)
    val candidates = if (usePortrait) about?.heroPosters.orEmpty() else emptyList()
    val heroProvisional = about?.heroProvisional == true
    var heroPick by remember(heroKey) { mutableStateOf(VeraHeroPick.cached(heroKey)) }
    // (done only once a pick has been made from About's posters: until then the top stays empty, so the first
    // poster, maybe the card's own art, never shows before the one chosen)
    var pickDone by remember(heroKey) { mutableStateOf(heroPick != null) }
    LaunchedEffect(heroKey, candidates, heroProvisional) {
        if (candidates.isEmpty()) return@LaunchedEffect
        if (heroPick == null || candidates.none { it.url == heroPick }) {
            pickDone = false
            heroPick = VeraHeroPick.chooseForDisplay(
                context,
                heroKey,
                heroCard,
                candidates,
                ahead = com.notdxbi.dxbi.tv.phone.net.VeraPreload.now(context) == com.notdxbi.dxbi.tv.phone.net.VeraPreload.Full,
                provisional = heroProvisional,
            ) { failedArt = failedArt + it }
        }
        pickDone = !heroProvisional || heroPick != null
    }
    val heroTop = if (!usePortrait || !pickDone) null
    else heroPick?.takeUnless { it in failedArt } ?: candidates.firstOrNull { it.url !in failedArt }?.url
    val showFallback = !usePortrait || (aboutLoaded && (candidates.isEmpty() || pickDone) && heroTop == null)
    val heroBase = if (showFallback) {
        veraHeroBase(usePortrait, title).firstOrNull { it !in failedArt && !veraPosterPlaceholder.containsMatchIn(it) }
    } else null
    var topReady by remember(heroTop) { mutableStateOf(false) }
    // Where the faces are on the tall poster (Jev, VeraHeroFrame.kt): known ahead from the prefetch, or asked now
    var heroFace by remember(heroTop) { mutableStateOf(heroTop?.let { VeraHeroFrame.known(it) }?.getOrNull()) }
    var heroTopAspect by remember(heroTop) { mutableStateOf(1.5f) }
    LaunchedEffect(heroTop) {
        val u = heroTop ?: return@LaunchedEffect
        if (VeraHeroFrame.known(u) == null) heroFace = VeraHeroFrame.face(context, u)
    }
    val screenHeightDp = LocalConfiguration.current.screenHeightDp
    val portraitHeroHeight = (screenHeightDp * 0.54f).dp.coerceIn(390.dp, 490.dp)
    val backdropHeroHeight = 326.dp
    val heroHeight = if (usePortrait) portraitHeroHeight else backdropHeroHeight
    // The card's poster can have the title printed on it (TMDB says which do): then no logo over it
    val artWorded = usePortrait && heroBase != null && veraPosterWorded(heroBase, about) == true

    // Dual ambient palette extracted from hero art (cached for Frame 0 on revisit): from the poster that stays
    val paletteArt = heroTop ?: heroBase
    // (each picture that has drawn: the palette waits for its own art, whichever layer drew it, and whenever)
    var loadedArt by remember(title.type, title.id, wide) { mutableStateOf(emptySet<String>()) }
    val artReady = paletteArt != null && paletteArt in loadedArt
    // (the last palette stays until the next is ready: no flash of the plain background while the hero is chosen)
    var palette by remember(title.type, title.id) { mutableStateOf(VeraDetailBlur[paletteArt]) }
    LaunchedEffect(paletteArt, artReady) {
        if (paletteArt == null) return@LaunchedEffect
        VeraDetailBlur[paletteArt]?.let { palette = it; return@LaunchedEffect }
        if (artReady) VeraDetailBlur.extract(context, paletteArt)?.let { palette = it }
    }

    // Inline 2-tab swipe & transition state for Series (Episodes | Cast, Extras & More) — unified VeraTabPager
    val tabScroll = rememberScrollState()
    val tabPairs = remember(tabs) { tabs.map { it to it } }
    val tabPager = key(title.type, title.id, seriesExpanded) {
        rememberVeraTabPager(tabs, tab, onTo = @androidx.compose.runtime.DontMemoize { tab = it })
    }

    val barHeight = WindowInsets.safeDrawing.asPaddingValues().calculateTopPadding() + 60.dp
    val barPx = with(LocalDensity.current) { barHeight.toPx() }
    val aboveTabs = remember { setOf("art", "failed", "play", "buttons", "story", "brands") }
    val portraitTabsIndex = 3 + (if (storyShown) 1 else 0) + (if (brandsShown) 1 else 0)
    // Align the incoming Series tab with the current header scroll before a swipe or tab tap (including reduced-motion instant jumps).
    fun lineUpSeriesTabs(fromTab: String) {
        if (!isSeries || !seriesExpanded || wide) return
        val from = if (fromTab == "Episodes") listState else moreList
        val to = if (fromTab == "Episodes") moreList else listState
        if (from.firstVisibleItemIndex < portraitTabsIndex) {
            to.requestScrollToItem(from.firstVisibleItemIndex, from.firstVisibleItemScrollOffset)
        } else if (to.firstVisibleItemIndex < portraitTabsIndex) {
            to.requestScrollToItem(portraitTabsIndex, -barPx.toInt())
        }
    }

    @Composable
    fun SeriesTabBar(topPad: Dp = 10.dp) {
        Column(Modifier.fillMaxWidth().padding(top = topPad)) {
            Row(Modifier.fillMaxWidth().horizontalScroll(tabScroll).padding(horizontal = VeraSpace.tabsInset)) {
                VeraTypeTabs(
                    tabPairs,
                    tab,
                    onSelect = { nextTab ->
                        if (nextTab != tab) lineUpSeriesTabs(tab)
                        tab = nextTab
                    },
                    pagerProgress = tabPager.progress,
                )
            }
            Box(Modifier.fillMaxWidth().height(1.dp).background(VeraTokens.Hairline))
        }
    }

    @Composable
    fun HeroSection(
        heroHeight: Dp,
        logoMaxH: Dp,
        logoTextSize: Int,
        contentPad: PaddingValues,
        portraitMode: Boolean,
        scrollState: LazyListState = listState,
    ) {
        VeraDetailHeroSection(
            title = title,
            about = about,
            scores = scores,
            metaExtra = metaExtra,
            // (not said twice: "Coming ..." is on the button then)
            releaseBadge = releaseBadge?.takeUnless { coming != null && it.kind == VeraTitleMetadata.ReleaseKind.UPCOMING },
            wide = wide,
            calm = calm,
            heroHeight = heroHeight,
            logoMaxH = logoMaxH,
            logoTextSize = logoTextSize,
            contentPad = contentPad,
            portraitMode = portraitMode,
            scrollState = scrollState,
            heroBase = heroBase,
            heroTop = heroTop,
            topReady = topReady,
            heroFace = heroFace,
            heroTopAspect = heroTopAspect,
            artWorded = artWorded,
            logo = pageLogo,
            logoSettled = aboutLoaded,
            onHeroBaseLoaded = { loadedArt = loadedArt + it },
            onHeroBaseError = { failedArt = failedArt + it },
            onHeroTopSuccess = { url, aspect ->
                if (aspect != null) heroTopAspect = aspect
                topReady = true
                loadedArt = loadedArt + url
            },
            onHeroTopError = { failedArt = failedArt + it },
            onLogoError = { url, error -> logos.fail(url, error) },
            ratingsRevealed = ratingsShown,
            detailsAlpha = { detailsAlpha },
        )
    }

    @Composable
    fun PlayActionRow(pad: PaddingValues, topPad: Dp = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.detailPlayTop) {
        VeraDetailPlayActionRow(
            pad = pad,
            topPad = topPad,
            rating = rating,
            effectivePlayLabel = effectivePlayLabel,
            ready = ready,
            playBusy = playBusy,
            isResuming = isResuming,
            effectiveResumeProgress = effectiveResumeProgress,
            playLabelAlpha = playLabelAlpha,
            onPlay = onPlay,
            onRestart = onRestart,
            coming = coming,
        )
    }

    @Composable
    fun CircleActionsRow(pad: PaddingValues, topPad: Dp = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.detailActionsTop) {
        VeraDetailCircleActionsRow(
            pad = pad,
            topPad = topPad,
            inList = inList,
            coreReady = coreReady,
            download = download,
            ready = ready,
            // (one that's under way keeps its menu)
            showDownload = showDownload && coming == null || download.item != null,
            onToggleList = {
                val who = viewerId
                if (stremio.viewer.value?.id == who) stremio.setInList(!inList)
            },
            onStreams = onStreams,
            onMore = { moreSheet = true },
            onListHold = { com.notdxbi.dxbi.tv.phone.ui.library.VeraCategoryPick.ask(title, viewerId) },
        )
    }

    // #24: Lumi, what happened, Try again and Downloads (or Play downloaded), 31 dp under the hero. Try again fades
    // the block out (Dur.Exit), then asks again in place: the page stays hero-only (no Play pill, no action row)
    // until the new answer, and the block fades back in if it is another failure.
    @Composable
    fun FailedBlock(pad: PaddingValues) {
        val fade = remember(title.type, title.id) { Animatable(if (calm) 1f else 0f) }
        var leaving by remember(title.type, title.id) { mutableStateOf(false) }
        LaunchedEffect(failHeld, title.type, title.id) {
            leaving = false
            if (failHeld) fade.snapTo(0f)
            else if (calm) fade.snapTo(1f)
            else fade.animateTo(1f, tween(VeraMotion.Dur.Ui, easing = VeraMotion.Decelerate))
        }
        // (while held the block is gone, not just see-through: nothing to tap or read out)
        if (failHeld) return
        VeraReachFailure(
            "This title's details didn't load. Check your connection, then try again.",
            Modifier.padding(pad).padding(top = VeraSpace.detailFailTop).graphicsLayer { alpha = fade.value },
            onRetry = {
                if (!leaving) {
                    scope.launch {
                        runDetailFailedRetry(
                            setLeaving = { leaving = it },
                            fadeOut = { if (!calm) fade.animateTo(0f, tween(VeraMotion.Dur.Exit, easing = androidx.compose.animation.core.LinearEasing)) },
                            onRetry = onRetryDetails,
                        )
                    }
                }
            },
            onDownloads = onFailSecond,
            secondLabel = if (failSecond == DetailAnswer.Second.PlayDownloaded) "Play downloaded" else "Downloads",
            secondIcon = if (failSecond == DetailAnswer.Second.PlayDownloaded) VeraUiIcons.Play else VeraUiIcons.Download,
        )
    }

    @Composable
    fun StoryBlock(story: String?, pad: PaddingValues, collapsedLines: Int = 3) {
        val whole = storyExpanded
        val storyStyle = MaterialTheme.typography.bodyMedium
        val measurer = rememberTextMeasurer()
        Column(
            Modifier
                .fillMaxWidth()
                .padding(pad)
                .padding(horizontal = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gutter)
                .padding(top = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.detailStoryTop)
                .animateContentSize(animationSpec = if (calm) snap() else VeraMotion.fluid()),
        ) {
            // (D9: until the story is known, its lines and the "more" line under them are held as tiles)
            // (the same Text and "more" line, unseen, hold the height, so the real text lands without a nudge)
            if (story == null && storyPending) Column(Modifier.fillMaxWidth().clearAndSetSemantics {}) {
                Box(Modifier.fillMaxWidth()) {
                    Text("", style = storyStyle, minLines = collapsedLines, modifier = Modifier.fillMaxWidth())
                    Column(Modifier.matchParentSize()) {
                        repeat(collapsedLines) { line ->
                            Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.CenterStart) {
                                Box(
                                    Modifier
                                        .fillMaxWidth(if (line == collapsedLines - 1) VeraSize.storyTileLastLine else 1f)
                                        .height(VeraSize.makerTileHeight)
                                        .clip(RoundedCornerShape(VeraRadius.Micro))
                                        .background(VeraTokens.Placeholder),
                                )
                            }
                        }
                    }
                }
                Text("more", style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = VeraSpace.xs).alpha(0f))
            }
            // (D9: whether "more" shows is measured in the first frame, not after the first layout)
            if (story != null) BoxWithConstraints(Modifier.fillMaxWidth()) {
                val width = constraints.maxWidth
                val canExpand = remember(story, width, collapsedLines, storyStyle) {
                    measurer.measure(story, storyStyle, TextOverflow.Ellipsis, maxLines = collapsedLines, constraints = Constraints(maxWidth = width)).hasVisualOverflow
                }
                // (a story that arrives after its tiles keeps their height: a short one leaves the space empty)
                Column(Modifier.fillMaxWidth().then(if (canExpand || whole) Modifier.clickable { storyExpanded = !storyExpanded } else Modifier)) {
                    Text(
                        story,
                        color = VeraTokens.TextPrimary,
                        style = storyStyle,
                        maxLines = if (whole) Int.MAX_VALUE else collapsedLines,
                        minLines = if (storyTiled && !whole) collapsedLines else 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (!whole && canExpand) {
                        Text("more", color = Dx.Muted, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = VeraSpace.xs))
                    } else if (!whole && storyTiled) {
                        Text("more", style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = VeraSpace.xs).alpha(0f).clearAndSetSemantics {})
                    }
                }
            }
            if (makerShown) {
                Spacer(Modifier.height(com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.detailMakerTop))
                // 0: the names, 1: a tile while they may still come, 2: kept as empty space (D9)
                val makerState = when {
                    makerPeople.isNotEmpty() -> 0
                    makerPending -> 1
                    else -> 2
                }
                // Keep the last non-empty maker list so a fading-out state 0 never reads an empty list
                // mid-Crossfade (e.g. while the page exits and details clears, or core metadata omits directors).
                val lastMakerPeople = remember(title.type, title.id) { arrayOf(makerPeople) }
                SideEffect { if (makerPeople.isNotEmpty()) lastMakerPeople[0] = makerPeople }
                Crossfade(makerState, animationSpec = if (calm) snap() else tween(VeraMotion.Dur.Reveal), label = "maker") { st ->
                    Box(contentAlignment = Alignment.CenterStart) {
                        // (an empty line of the same type holds the height in every state)
                        Text("", style = MaterialTheme.typography.bodySmall, modifier = Modifier.clearAndSetSemantics {})
                        when (st) {
                            0 -> {
                                val shownMakers = makerPeople.ifEmpty { lastMakerPeople[0] }
                                val first = shownMakers.firstOrNull()
                                if (first != null) Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(makerPrefix, color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
                                    val namesText = shownMakers.take(2).joinToString(", ") { it.name }
                                    Text(
                                        namesText,
                                        color = VeraTokens.TextSecondary,
                                        style = MaterialTheme.typography.bodySmall,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.veraPress(0.95f).clip(RoundedCornerShape(VeraRadius.Micro)).clickable { openPerson(first, if (title.type == "series") "Creator" else "Director") },
                                    )
                                }
                            }
                            1 -> Box(
                                Modifier
                                    .size(VeraSize.makerTileWidth, VeraSize.makerTileHeight)
                                    .clip(RoundedCornerShape(VeraRadius.Micro))
                                    .background(VeraTokens.Placeholder)
                                    .clearAndSetSemantics {},
                            )
                        }
                    }
                }
            }
        }
    }

    @Composable
    fun BrandsRow(pad: PaddingValues, topPad: Dp = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.detailBrandsTop) {
        if (!brandsShown) return
        val g = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gutter
        val filled = brands.isNotEmpty()
        val fill by animateFloatAsState(if (filled) 1f else 0f, if (calm) snap() else tween(VeraMotion.Dur.Reveal), label = "brands")
        // (a name pill grows with large text instead of cutting the name to "SO…": as tall as one line of its
        // label needs and as wide as the name, never narrower than a logo pill nor wider than the gutters allow;
        // the waiting tiles and the row take the same height, so filling in doesn't move what's below)
        val nameStyle = MaterialTheme.typography.labelSmall
        val pillH = maxOf(VeraSize.brandPill, with(LocalDensity.current) { nameStyle.lineHeight.toDp() } + VeraSpace.xs * 2)
        val pillMaxW = (LocalConfiguration.current.screenWidthDp.dp - g * 2).coerceAtLeast(VeraSize.brandPillWidth)
        Column(Modifier.fillMaxWidth().padding(pad).padding(top = topPad)) {
            Text(
                brandHeading,
                color = Dx.Muted,
                style = MaterialTheme.typography.bodySmall,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier
                    .padding(horizontal = g)
                    .graphicsLayer { alpha = fill }
                    .then(if (filled) Modifier else Modifier.clearAndSetSemantics {}),
            )
            Spacer(Modifier.height(VeraSpace.sm))
            // (one row of tiles while About may still name them; then the same height, filled or kept empty)
            Box(Modifier.fillMaxWidth().height(pillH)) {
                if (!aboutLoaded || fill < 1f) {
                    Row(
                        Modifier.padding(horizontal = g).graphicsLayer { alpha = if (aboutLoaded && !filled) 0f else 1f - fill }.clearAndSetSemantics {},
                        horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm),
                    ) {
                        repeat(3) {
                            Box(Modifier.size(VeraSize.brandPillWidth, pillH).clip(RoundedCornerShape(VeraRadius.Small)).background(VeraTokens.Placeholder))
                        }
                    }
                }
                if (filled) {
                val brandKeys = remember(brands) { veraUniqueKeys(brands) { "${it.kind}:${it.id ?: it.name}" } }
                LazyRow(
                Modifier.graphicsLayer { alpha = fill },
                contentPadding = PaddingValues(horizontal = g),
                horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm),
            ) {
                itemsIndexed(brands, key = { i, _ -> brandKeys[i] }, contentType = { _, _ -> "brand" }) { _, b ->
                    // (TVDB's and TVMaze's networks have no TMDB id: nothing to filter a grid by, so not a button)
                    val canOpen = b.id != null
                    Box(
                        Modifier
                            .then(if (b.logo != null) Modifier.width(VeraSize.brandPillWidth) else Modifier.widthIn(min = VeraSize.brandPillWidth, max = pillMaxW))
                            .height(pillH)
                            .veraPress(0.95f, enabled = canOpen)
                            .clip(RoundedCornerShape(VeraRadius.Small))
                            .background(VeraTokens.Surface2)
                            .border(1.dp, VeraTokens.Divider, RoundedCornerShape(VeraRadius.Small))
                            .then(if (canOpen) Modifier.clickable { openBrand(b) } else Modifier)
                            .padding(horizontal = VeraSpace.md, vertical = VeraSpace.xs),
                        contentAlignment = Alignment.Center,
                    ) {
                        if (b.logo != null) {
                            AsyncImage(
                                model = b.logo,
                                contentDescription = b.name,
                                contentScale = ContentScale.Fit,
                                colorFilter = ColorFilter.tint(Color.White),
                                modifier = Modifier.fillMaxSize(),
                            )
                        } else {
                            Text(
                                b.name.uppercase(),
                                color = VeraTokens.TextPrimary,
                                style = nameStyle,
                                fontWeight = FontWeight.Bold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
            }
            }
            }
        }
    }

    fun LazyListScope.castExtrasAndMoreContent(itemMod: Modifier) {
        if (rating != null && (finished || rating.saved?.choice != null)) {
            item(key = "rating", contentType = "rating") {
                RatingEditor(rating, itemMod.padding(horizontal = Gutter))
            }
        }
        if (cast.isNotEmpty() || facts.isNotEmpty()) {
            item(key = "castHeading", contentType = "castHeading") {
                Row(
                    itemMod
                        .fillMaxWidth()
                        .veraPress(0.982f).clickable { aboutSheet = true }
                        .padding(start = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gutter, end = VeraSpace.md, top = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.detailSectionTop, bottom = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.detailSectionBottom),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("Cast & Crew", color = Dx.Text, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                    Icon(VeraUiIcons.ChevronRight, contentDescription = "All cast and info", tint = Dx.Muted)
                }
            }
            if (cast.isNotEmpty()) {
                item(key = "castRow", contentType = "castRow") {
                    val castKeys = remember(cast) { veraUniqueKeys(cast) { VeraAbout.personKey(it) } }
                    LazyRow(itemMod, contentPadding = PaddingValues(horizontal = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gutter), horizontalArrangement = Arrangement.spacedBy(VeraSpace.md)) {
                        itemsIndexed(cast, key = { i, _ -> castKeys[i] }, contentType = { _, _ -> "cast" }) { _, p ->
                            VeraCastMember(p) { openPerson(p) }
                        }
                    }
                }
            }
        }
        // Trailers & Extras
        if (videos.isNotEmpty()) {
            item(key = "trailersHeading", contentType = "trailersHeading") {
                Text(
                    "Trailers & Extras",
                    color = Dx.Text,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                    modifier = itemMod.padding(start = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gutter, end = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gutter, top = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.detailSectionTop + VeraSpace.hair, bottom = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.detailSectionBottom),
                )
            }
            item(key = "trailersRow", contentType = "trailersRow") {
                val videoKeys = remember(videos) { veraUniqueKeys(videos) { it.key } }
                LazyRow(itemMod, contentPadding = PaddingValues(horizontal = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gutter), horizontalArrangement = Arrangement.spacedBy(VeraSpace.md)) {
                    itemsIndexed(videos, key = { i, _ -> videoKeys[i] }, contentType = { _, _ -> "trailer" }) { _, v ->
                        Column(
                            Modifier
                                .width(192.dp)
                                .veraPress(0.96f)
                                .clip(RoundedCornerShape(VeraRadius.Small))
                                .clickable { youtube(v.key) },
                        ) {
                            Box(
                                Modifier
                                    .fillMaxWidth()
                                    .aspectRatio(16f / 9f)
                                    .clip(RoundedCornerShape(VeraRadius.Small))
                                    .background(VeraTokens.Surface2),
                            ) {
                                AsyncImage(
                                    model = "https://img.youtube.com/vi/${v.key}/hqdefault.jpg",
                                    contentDescription = v.name,
                                    contentScale = ContentScale.Crop,
                                    modifier = Modifier.fillMaxSize(),
                                )
                                Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.18f)))
                                VeraPlayCircle(36, Modifier.align(Alignment.Center))
                            }
                            Spacer(Modifier.height(VeraSpace.sm))
                            Text(v.name, color = Dx.Text, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text("${v.type} · YouTube", color = Dx.Muted, style = MaterialTheme.typography.bodySmall, maxLines = 1)
                        }
                    }
                }
            }
        }
        // Collection / Franchise horizontal shelf directly above More Like This (movies & shows)
        val rawCol = more?.collection
        val colItems = rawCol?.items.orEmpty().filter { "${it.title.type}:${it.title.id}" !in likeGone }
        if (rawCol != null && colItems.size >= 2) {
            item(key = "collectionHeading", contentType = "collectionHeading") {
                Text(
                    rawCol.name,
                    color = Dx.Text,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                    modifier = itemMod.padding(start = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gutter, end = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gutter, top = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.detailSectionTop + VeraSpace.hair, bottom = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.detailSectionBottom),
                )
            }
            item(key = "collectionRow", contentType = "collectionRow") {
                val todayIso = remember { com.notdxbi.dxbi.tv.phone.net.VeraCollectionRules.localTodayIso() }
                val curIdx = remember(colItems) { colItems.indexOfFirst { it.current } }
                val initialIndex = if (curIdx > 1) curIdx - 1 else 0
                val rowState = rememberSaveable(title.type, title.id, rawCol.name, saver = LazyListState.Saver) {
                    LazyListState(firstVisibleItemIndex = initialIndex)
                }
                val cardW = veraPosterWidth()
                val shape = RoundedCornerShape(VeraRadius.Poster)
                val colKeys = remember(colItems) {
                    veraUniqueKeys(colItems) {
                        if (it.title.type.isBlank() || it.title.id.isBlank()) "" else "col:${it.title.type}:${it.title.id}"
                    }
                }
                LazyRow(
                    state = rowState,
                    modifier = itemMod,
                    contentPadding = PaddingValues(horizontal = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gutter),
                    horizontalArrangement = Arrangement.spacedBy(com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.posterGap),
                ) {
                    itemsIndexed(colItems, key = { i, _ -> colKeys[i] }, contentType = { _, _ -> "collectionPoster" }) { _, entry ->
                        val t = entry.title
                        val sub = com.notdxbi.dxbi.tv.phone.net.VeraCollectionRules.formatSubtitle(t.year, entry.releaseDate, todayIso, entry.upcoming)
                        Column(Modifier.width(cardW)) {
                            if (entry.current) {
                                Box(
                                    Modifier
                                        .fillMaxWidth()
                                        .aspectRatio(2f / 3f)
                                        .clip(shape)
                                        .border(1.5.dp, VeraTokens.BorderBold, shape)
                                        .clearAndSetSemantics { contentDescription = "${t.name}, currently viewing" },
                                ) {
                                    Art(t.art, t.name, Modifier.fillMaxSize())
                                }
                            } else {
                                VeraHoldBox(
                                    Modifier.fillMaxWidth().aspectRatio(2f / 3f),
                                    shape,
                                    onOpen = { onOpen(t) },
                                    onHold = { likeHeld = VeraHomeHeld(t, who = viewerId) },
                                    page = t,
                                ) {
                                    Art(t.art, t.name, Modifier.fillMaxSize())
                                }
                            }
                            Column(Modifier.fillMaxWidth().padding(top = VeraSpace.sm, start = VeraSpace.nudge, end = VeraSpace.nudge)) {
                                Text(
                                    t.name,
                                    color = Dx.Text,
                                    style = MaterialTheme.typography.bodySmall,
                                    // (large text wraps the name: one line at 2x left two films as "Godzilla …")
                                    maxLines = veraCaptionLines(LocalDensity.current.fontScale),
                                    overflow = TextOverflow.Ellipsis,
                                )
                                sub.text?.let { label ->
                                    Text(
                                        label,
                                        color = if (sub.upcoming) VeraTokens.StatusWarn else Dx.Muted,
                                        style = MaterialTheme.typography.bodySmall,
                                        fontWeight = if (sub.upcoming) FontWeight.Medium else FontWeight.Normal,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
        // More Like This horizontal shelf (with long-press Hold menu + Undo + optional Poster Labels)
        val colIds = if (colItems.size >= 2) colItems.mapTo(HashSet()) { it.title.id } else emptySet()
        val like = more?.like.orEmpty().veraShown(likeGone).filter { it.id !in colIds }
        if (more == null || like.isNotEmpty() || more?.tmdb == false) {
            item(key = "likeHeading", contentType = "likeHeading") {
                Text(
                    "More Like This",
                    color = Dx.Text,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                    modifier = itemMod.padding(start = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gutter, end = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gutter, top = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.detailSectionTop + VeraSpace.hair, bottom = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.detailSectionBottom),
                )
            }
            when {
                more == null -> item(key = "likeLoading", contentType = "likeLoading") { Box(itemMod) { VeraTabLoading() } }
                like.isEmpty() -> item(key = "likeEmpty", contentType = "likeEmpty") {
                    Box(itemMod) {
                        VeraTabNote(if (more?.tmdb == false) "A TMDB key in Vera settings shows titles like this one here." else "Nothing like this one yet.")
                    }
                }
                else -> item(key = "likeRow", contentType = "likeRow") {
                    val cardW = veraPosterWidth()
                    val shownLike = remember(like) { like.take(20) }
                    val likeKeys = remember(shownLike) {
                        veraUniqueKeys(shownLike) { if (it.type.isBlank() || it.id.isBlank()) "" else "${it.type}:${it.id}" }
                    }
                    LazyRow(itemMod, contentPadding = PaddingValues(horizontal = Gutter), horizontalArrangement = Arrangement.spacedBy(VeraSpace.posterGap)) {
                        itemsIndexed(shownLike, key = { i, _ -> likeKeys[i] }, contentType = { _, _ -> "likePoster" }) { _, t ->
                            Column(Modifier.width(cardW)) {
                                VeraHoldBox(
                                    Modifier.fillMaxWidth().aspectRatio(2f / 3f),
                                    RoundedCornerShape(VeraRadius.Poster),
                                    onOpen = { onOpen(t) },
                                    onHold = { likeHeld = VeraHomeHeld(t, who = viewerId) },
                                    page = t,
                                ) {
                                    Art(t.art, t.name, Modifier.fillMaxSize())
                                }
                                if (showPosterLabels) VeraPosterCaption(t.name, t.year)
                            }
                        }
                    }
                }
            }
        }
    }

    val factsIn = com.notdxbi.dxbi.tv.phone.ui.shared.rememberVeraFacts()
    com.notdxbi.dxbi.tv.phone.ui.shared.VeraTitlePageHero(
        heroHeight,
        // (drawn, or there is none to wait for: not while the poster to show is still being picked)
        pictureReady = topReady || heroBase in loadedArt || (aboutLoaded && showFallback && heroBase == null),
        shown = { !wide && contentAlpha >= 1f },
    )
    Box(Modifier.fillMaxSize().veraDetailBackdrop(palette)) {
        if (!wide) {
            if (isSeries && seriesExpanded) {
                // Keep the incoming tab lined up with the visible header when a swipe starts.
                val lineUpDrag by rememberUpdatedState(@androidx.compose.runtime.DontMemoize {
                    val settled = tabs.getOrElse(tabPager.pager.settledPage) { "Episodes" }
                    lineUpSeriesTabs(settled)
                })
                LaunchedEffect(tabPager, listState, moreList) {
                    snapshotFlow { tabPager.pager.isScrollInProgress }.collect { moving ->
                        if (moving) lineUpDrag()
                    }
                }
                val pinnedBg = if (VeraLook.theme.value == VeraLook.VERA) VeraTokens.ObsidianGround else VeraLook.theme.value.background
                VeraTabPager(
                    tabPager,
                    Modifier.fillMaxSize().graphicsLayer { alpha = contentAlpha },
                    enabled = !moreSheet && !aboutSheet && !reviewsOpen && likeHeld == null,
                ) { pageTab, index ->
                    val pageList = if (pageTab == "Episodes") listState else moreList
                    val stillMod = Modifier.veraTabStill(tabPager, index)
                    val pageTabsPinned by remember(pageList, barPx) {
                        derivedStateOf {
                            val items = pageList.layoutInfo.visibleItemsInfo
                            val bar = items.firstOrNull { it.key == "tabs" }
                            if (bar != null) bar.offset <= barPx + 1f else items.firstOrNull()?.let { it.key !in aboveTabs } == true
                        }
                    }
                    Box(Modifier.fillMaxSize()) {
                        VeraHoldScrolls(pageList, top = 112.dp) {
                            LazyColumn(
                                state = pageList,
                                modifier = Modifier.fillMaxSize(),
                                contentPadding = PaddingValues(bottom = 44.dp + bottom),
                            ) {
                                item(key = "art", contentType = "hero") {
                                    Box(stillMod) {
                                        HeroSection(
                                            heroHeight = heroHeight,
                                            logoMaxH = 128.dp,
                                            logoTextSize = 30,
                                            contentPad = PaddingValues(0.dp),
                                            portraitMode = usePortrait,
                                            scrollState = pageList,
                                        )
                                    }
                                }
                                if (failed) item(key = "failed", contentType = "failed") { Box(stillMod.then(factsIn)) { FailedBlock(PaddingValues(0.dp)) } } else {
                                item(key = "play", contentType = "actions") { Box(stillMod.then(factsIn)) { PlayActionRow(PaddingValues(0.dp), topPad = 6.dp) } }
                                item(key = "buttons", contentType = "circleActions") { Box(stillMod.then(factsIn)) { CircleActionsRow(PaddingValues(0.dp), topPad = 14.dp) } }
                                if (storyShown) item(key = "story", contentType = "story") { Box(stillMod.then(factsIn)) { StoryBlock(title.description, PaddingValues(0.dp)) } }
                                if (brandsShown) {
                                    item(key = "brands", contentType = "brands") { Box(stillMod.then(factsIn)) { BrandsRow(PaddingValues(0.dp), topPad = 14.dp) } }
                                }
                                item(key = "tabs", contentType = "tabs") { Box(stillMod.then(factsIn)) { SeriesTabBar(topPad = 14.dp) } }
                                if (pageTab == "Episodes") {
                                    episodes?.invoke(this, factsIn)
                                } else {
                                    castExtrasAndMoreContent(factsIn)
                                }
                                if (details == null || details.state == com.notdxbi.dxbi.tv.phone.Load.Loading) {
                                    item(key = "loading", contentType = "loading") {
                                        Box(Modifier.fillMaxWidth().padding(VeraSpace.xxxl), contentAlignment = Alignment.Center) {
                                            VeraCinemaArc(color = Dx.Accent, size = 28.dp)
                                        }
                                    }
                                }
                                }
                            }
                        }
                        if (pageTabsPinned) {
                            Box(stillMod.then(factsIn).padding(top = barHeight).background(pinnedBg)) { SeriesTabBar(topPad = 0.dp) }
                        }
                    }
                }
            } else {
                VeraHoldScrolls(listState, top = 112.dp) {
                    LazyColumn(
                        state = listState,
                        modifier = Modifier.fillMaxSize().graphicsLayer { alpha = contentAlpha },
                        contentPadding = PaddingValues(bottom = 44.dp + bottom),
                    ) {
                        item(key = "art", contentType = "hero") {
                            HeroSection(
                                heroHeight = heroHeight,
                                logoMaxH = 128.dp,
                                logoTextSize = 30,
                                contentPad = PaddingValues(0.dp),
                                portraitMode = usePortrait,
                            )
                        }
                        // #24: when nothing answered, the hero and the reach block only
                        if (failed) item(key = "failed", contentType = "failed") { Box(factsIn) { FailedBlock(PaddingValues(0.dp)) } } else {
                        item(key = "play", contentType = "actions") { Box(factsIn) { PlayActionRow(PaddingValues(0.dp), topPad = 6.dp) } }
                        item(key = "buttons", contentType = "circleActions") { Box(factsIn) { CircleActionsRow(PaddingValues(0.dp), topPad = 14.dp) } }
                        if (storyShown) item(key = "story", contentType = "story") { Box(factsIn) { StoryBlock(title.description, PaddingValues(0.dp)) } }
                        if (brandsShown) {
                            item(key = "brands", contentType = "brands") { Box(factsIn) { BrandsRow(PaddingValues(0.dp), topPad = 14.dp) } }
                        }
                        if (isSeries) {
                            seasonsShelf?.invoke(this, about?.seasonPosters.orEmpty())
                            if (!castWaits) castExtrasAndMoreContent(factsIn)
                        } else {
                            castExtrasAndMoreContent(factsIn)
                        }
                        if (details == null || details.state == com.notdxbi.dxbi.tv.phone.Load.Loading) {
                            item(key = "loading", contentType = "loading") {
                                Box(Modifier.fillMaxWidth().padding(VeraSpace.xxxl), contentAlignment = Alignment.Center) {
                                    VeraCinemaArc(color = Dx.Accent, size = 28.dp)
                                }
                            }
                        }
                        }
                    }
                }
            }
        } else {
            val startInset = WindowInsets.safeDrawing.only(WindowInsetsSides.Start).asPaddingValues()
            val rightInsets = WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.End)
            Row(Modifier.fillMaxSize().graphicsLayer { alpha = contentAlpha }) {
                LazyColumn(
                    state = listState,
                    modifier = Modifier.weight(0.45f).fillMaxHeight(),
                    contentPadding = PaddingValues(bottom = 44.dp + bottom),
                ) {
                    item(key = "art", contentType = "hero") {
                        HeroSection(
                            heroHeight = 200.dp,
                            logoMaxH = 56.dp,
                            logoTextSize = 22,
                            contentPad = startInset,
                            portraitMode = false,
                        )
                    }
                    if (failed) item(key = "failed", contentType = "failed") { FailedBlock(startInset) } else {
                    item(key = "play", contentType = "actions") { PlayActionRow(startInset, topPad = 8.dp) }
                    item(key = "buttons", contentType = "circleActions") { CircleActionsRow(startInset, topPad = 12.dp) }
                    if (storyShown) item(key = "story", contentType = "story") { StoryBlock(title.description, startInset, collapsedLines = 3) }
                    if (brandsShown) {
                        item(key = "brands", contentType = "brands") { BrandsRow(startInset, topPad = 12.dp) }
                    }
                    if (details == null || details.state == com.notdxbi.dxbi.tv.phone.Load.Loading) {
                        item(key = "loading", contentType = "loading") {
                            Box(Modifier.fillMaxWidth().padding(VeraSpace.xxl), contentAlignment = Alignment.Center) {
                                VeraCinemaArc(color = Dx.Accent, size = 28.dp)
                            }
                        }
                    }
                    }
                }
                Box(Modifier.width(1.dp).fillMaxHeight().background(VeraTokens.Hairline))
                Column(Modifier.weight(0.55f).fillMaxHeight().windowInsetsPadding(rightInsets)) {
                    if (failed) {
                        // (#24: the rest of the page stays blank)
                    } else if (paneStreams && streamsPane != null) {
                        BackHandler { onCloseStreams?.invoke() }
                        Row(
                            Modifier.fillMaxWidth().veraPress(0.982f).clickable { onCloseStreams?.invoke() }.padding(horizontal = VeraSpace.md, vertical = VeraSpace.md),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(VeraUiIcons.ArrowBack, contentDescription = null, tint = Dx.Text)
                            Spacer(Modifier.width(VeraSpace.sm))
                            Text(if (isSeries) "Episodes" else "Details", color = Dx.Text, style = MaterialTheme.typography.labelLarge)
                        }
                        Box(Modifier.fillMaxWidth().height(1.dp).background(VeraTokens.Hairline))
                        Box(Modifier.weight(1f).fillMaxWidth()) { streamsPane() }
                    } else if (isSeries && seriesExpanded) {
                        SeriesTabBar(topPad = 4.dp)
                        VeraTabPager(
                            tabPager,
                            Modifier.weight(1f).fillMaxWidth(),
                            enabled = !moreSheet && !aboutSheet && !reviewsOpen && likeHeld == null,
                        ) { activeTab, _ ->
                            val rightList = rememberSaveable(title.type, title.id, activeTab, saver = LazyListState.Saver) { LazyListState() }
                            VeraHoldScrolls(rightList, top = 56.dp) {
                                LazyColumn(state = rightList, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = VeraSpace.section + bottom)) {
                                    if (activeTab == "Episodes") episodes?.invoke(this, Modifier)
                                    else castExtrasAndMoreContent(Modifier)
                                }
                            }
                        }
                    } else {
                        val rightList = rememberLazyListState()
                        VeraHoldScrolls(rightList, top = 16.dp) {
                            LazyColumn(state = rightList, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = VeraSpace.section + bottom)) {
                                if (isSeries) seasonsShelf?.invoke(this, about?.seasonPosters.orEmpty())
                                if (!castWaits) castExtrasAndMoreContent(Modifier)
                            }
                        }
                    }
                }
            }
        }

        // More Like This hold menu (VeraHoldMenu.kt)
        likeHeld?.let { h ->
            key(h) {
                VeraTitleHold(
                    stremio, h.t, h.who, remember { VeraHold.take() }, snack, scope,
                    onDismiss = { likeHeld = null },
                    onOpen = onOpen,
                    gone = { g, out -> val k = g.type + ":" + g.id; if (out) likeGone.add(k) else likeGone.remove(k) },
                )
            }
        }

        VeraSnackbarHost(snack, Modifier.align(Alignment.BottomCenter).padding(bottom = VeraSpace.lg + bottom, start = VeraSpace.sm, end = VeraSpace.sm))
    }

    // More bottom sheet. Trailers stay in Trailers & Extras.
    if (moreSheet) {
        ModalBottomSheet(
            onDismissRequest = { moreSheet = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = Dx.Surface,
            dragHandle = { VeraSheetHandle() },
        ) {
            Column(Modifier.fillMaxWidth().padding(bottom = VeraSpace.xxl + bottom)) {
                Text(
                    title.name,
                    color = Dx.Text,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(start = VeraSpace.gutter, end = VeraSpace.gutter).semantics { heading() },
                )
                // (main quest phase 4, D6: the menu recipe's meta line under the title; dividers only between groups)
                val moreMeta = (details?.title ?: title).let { t -> MoreSheetRows.meta(t.type, t.year ?: title.year, t.runtime ?: title.runtime) }
                if (moreMeta.isNotEmpty()) Text(
                    moreMeta,
                    color = Dx.Muted,
                    style = MaterialTheme.typography.bodySmall,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(start = VeraSpace.gutter, end = VeraSpace.gutter, top = VeraSpace.hair),
                )
                Spacer(Modifier.height(VeraSpace.md))
                HorizontalDivider(color = VeraTokens.Hairline)
                Column(Modifier.fillMaxWidth().padding(horizontal = VeraSpace.gutter)) {
                    val moreRows = MoreSheetRows.rows(hasRating = rating != null, canAllow = vera?.canAllow == true, hasVera = vera != null)
                    moreRows.forEachIndexed { moreAt, row -> val groupTop = MoreSheetRows.dividerBefore(moreRows, moreAt); when (row) {
                    MoreRow.Watched -> VeraDetailSheetRow(
                        if (watched) VeraUiIcons.Check else VeraUiIcons.CheckCircle,
                        MoreSheetRows.watchedLabel(watched),
                        accentTint = watched,
                        // (the core marks the title it has open, which isn't this one until it's ready)
                        enabled = coreReady,
                    ) {
                        moreSheet = false
                        val target = !watched
                        if (stremio.viewer.value?.id == viewerId) {
                            stremio.setWatched(target)
                            rating?.markWatched(target)
                            if (target && rating != null) {
                                // (the rating asks right under Play: bring it into view)
                                val play = activeList.layoutInfo.visibleItemsInfo.firstOrNull { it.key == "play" }
                                if (play == null || play.offset < barPx) {
                                    activeList.requestScrollToItem(1, -barPx.toInt())
                                }
                            }
                        }
                    }
                    MoreRow.Rating -> if (rating != null && rating.editorVisible) {
                        if (groupTop) HorizontalDivider(color = VeraTokens.Hairline)
                        RatingEditor(rating, inline = true)
                    }
                    MoreRow.Reviews -> VeraDetailSheetRow(VeraUiIcons.Star, "Reviews", showTopDivider = groupTop) {
                        moreSheet = false
                        onReviews()
                    }
                    MoreRow.AllowKids -> vera?.let { v ->
                        VeraDetailSheetRow(
                            VeraUiIcons.Kids,
                            if (v.allowed) "Allowed for kids" else "Allow for kids",
                            accentTint = v.allowed,
                            showTopDivider = groupTop,
                        ) {
                            moreSheet = false
                            val who = viewerId
                            scope.launch {
                                if (stremio.veraAllow(title.type, title.id, null, who) == null && stremio.viewer.value?.id == who) {
                                    snack.showSnackbar("That didn't work. Try again.", duration = SnackbarDuration.Short)
                                }
                            }
                        }
                    }
                    MoreRow.InfoCredits -> VeraDetailSheetRow(VeraUiIcons.Info, "Info & Credits", showTopDivider = groupTop) {
                        moreSheet = false
                        aboutSheet = true
                    }
                    MoreRow.Share -> VeraDetailSheetRow(VeraUiIcons.Share, "Share", showTopDivider = groupTop) {
                        moreSheet = false
                        val link = if (title.id.startsWith("tt")) "https://www.imdb.com/title/${title.id}" else title.name
                        context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, "${title.name} $link"), null))
                    }
                    MoreRow.Hide -> vera?.let { v ->
                        VeraDetailSheetRow(
                            VeraUiIcons.Block,
                            if (v.hidden) "Hidden (tap to unhide)" else "Hide from lists",
                            destructive = !v.hidden,
                            showTopDivider = groupTop,
                        ) {
                            moreSheet = false
                            val who = viewerId
                            val seq = ++hideSeq[0]
                            snack.currentSnackbarData?.dismiss()
                            scope.launch {
                                val hidden = stremio.veraHide(title, who)
                                if (seq != hideSeq[0] || stremio.viewer.value?.id != who) return@launch
                                if (hidden == null) snack.showSnackbar("That didn't work. Try again.", duration = SnackbarDuration.Short)
                                else say(who, if (hidden) "Hidden from your lists" else "It shows in your lists again") {
                                    if (seq == hideSeq[0] && stremio.viewer.value?.id == who) {
                                        hideSeq[0]++
                                        scope.launch { stremio.veraHide(title, who) }
                                    }
                                }
                            }
                        }
                    }
                    } }
                }
            }
        }
    }

    // Dedicated Reviews bottom sheet (opened from More → Reviews)
    if (reviewsOpen) {
        ModalBottomSheet(
            onDismissRequest = onReviews,
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = Dx.Surface,
            dragHandle = { VeraSheetHandle() },
        ) {
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = VeraSpace.xxl + bottom)) {
                reviews()
            }
        }
    }

    // Full Cast & About sheet (opened from Cast & Crew > or More → Info & Credits)
    if (aboutSheet) {
        ModalBottomSheet(
            onDismissRequest = { aboutSheet = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = Dx.Surface,
            dragHandle = { VeraSheetHandle() },
        ) {
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = VeraSpace.xxl + bottom)) {
                Text("Cast & Info", color = Dx.Text, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = Gutter))
                if (cast.isNotEmpty()) {
                    VeraSection("Cast & Crew")
                    FlowRow(Modifier.padding(horizontal = Gutter), horizontalArrangement = Arrangement.spacedBy(VeraSpace.md), verticalArrangement = Arrangement.spacedBy(VeraSpace.lg)) {
                        cast.forEach { p -> VeraCastMember(p) { aboutSheet = false; openPerson(p) } }
                    }
                }
                if (facts.isNotEmpty()) {
                    VeraSection("Details")
                    Column(Modifier.padding(horizontal = Gutter)) {
                        facts.forEach { (label, value) ->
                            Box(Modifier.fillMaxWidth().height(1.dp).background(Dx.Line))
                            Row(Modifier.fillMaxWidth().padding(vertical = VeraSpace.sm), verticalAlignment = Alignment.Top) {
                                // (the label's column grows with the text, so "Production" isn't broken mid-word at 2.0x; UX audit #14)
                                Text(label, color = Dx.Muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.width(88.dp * LocalDensity.current.fontScale.coerceIn(1f, 1.6f)).padding(end = VeraSpace.sm))
                                Text(value, color = Dx.Text, style = MaterialTheme.typography.bodySmall, textAlign = TextAlign.End, modifier = Modifier.weight(1f))
                            }
                        }
                        Box(Modifier.fillMaxWidth().height(1.dp).background(Dx.Line))
                    }
                }
            }
        }
    }
}
