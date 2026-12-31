package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import androidx.compose.ui.draw.drawBehind
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.traversalIndex
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import com.notdxbi.dxbi.tv.phone.StreamOption
import com.notdxbi.dxbi.tv.phone.StreamChoices
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.foundation.layout.asPaddingValues
import com.notdxbi.dxbi.tv.PlayTarget
import com.notdxbi.dxbi.tv.phone.AddonFiles
import com.notdxbi.dxbi.tv.phone.Details
import com.notdxbi.dxbi.tv.phone.Load
import com.notdxbi.dxbi.tv.phone.Review
import com.notdxbi.dxbi.tv.phone.Reviews
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.Video
import com.notdxbi.dxbi.tv.phone.ui.detail.DetailAnswer
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraFilmDownload
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraFilmPage
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraSeriesPage
import com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved
import com.notdxbi.dxbi.tv.phone.ui.settings.PinDialog
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraChoiceItem
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCinemaArc
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraDialog
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTicketFlight
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

/**
 * A title: art, what it is, Play, My List, reviews, and for a series its seasons and episodes.
 *
 * Play is instant: the streams for what Play would start are fetched as soon as the title's details
 * arrive. With dx.bi's Just press Play on, Play starts dx.bi's pick straight away; otherwise (or to
 * choose) the streams come up with that pick on top. Held sideways on a big enough screen, the
 * details sit on the left and the episodes (or a film's streams) on the right.
 *
 * Keep it small: at 250 and 276 registers R8 (8.13.19) wrote it in a way Android refuses to load (VerifyError), and
 * every title page closed the app. New state or effects go in a function of their own; AGENTS.md has the check.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DetailScreen(stremio: Stremio, type: String, id: String, preview: Title?, play: Boolean, onBack: () -> Unit, onSearch: (String) -> Unit, onOpenSearchGrid: (org.json.JSONObject) -> Unit = {}, resumeToken: Int = 0, resumeVideoId: String? = null, openSeason: Boolean = false, onOpen: (Title) -> Unit = {}, isCurrent: () -> Boolean = { true }, onDownloads: () -> Unit = {}) {
    val all by stremio.details.collectAsState()
    // what's shown is this title's (the model can still hold the last title's for a moment)
    // (a library addon's season pack, type "other": its files as seasons and episodes, read from their names)
    val details = remember(all, id, type) {
        all?.takeIf { it.metaId == id }?.let { d -> if (type == "other" && d.videos.isNotEmpty()) d.copy(videos = AddonFiles.asEpisodes(d.videos)) else d }
    }
    // what has episodes to pick from: a series, or a pack
    val episodic = type == "series" || type == "other"
    // (the name and logo the tapped poster showed stay once the title loads: swapping them for the loaded
    // title's flashed another name or logo, and the new logo was picked again)
    val shown = com.notdxbi.dxbi.tv.phone.ui.shared.rememberVeraSeen(details, id, kids = stremio.viewer.collectAsState().value?.kids != false)
    val title = remember(shown?.title, preview, id, type) { veraKeepPreview(shown?.title, preview?.takeIf { it.id == id }) ?: Title(id, type, "") }
    val context = LocalContext.current
    val config = LocalConfiguration.current
    val wide = config.screenWidthDp > config.screenHeightDp && config.screenWidthDp >= 600
    val logos = remember(type, id) { com.notdxbi.dxbi.tv.phone.ui.detail.VeraPageLogos(preview?.takeIf { it.id == id }?.logo) }
    var sheet by rememberSaveable { mutableStateOf(false) }
    // sideways: whether the right side shows the streams (a film always does)
    var paneStreams by rememberSaveable { mutableStateOf(false) }
    // the quality tapped for the TV with "Choose the stream myself": the list opens in it
    var listQuality by rememberSaveable { mutableStateOf<String?>(null) }
    var season by rememberSaveable { mutableStateOf<Int?>(null) }
    var veraSeasonTapped by rememberSaveable { mutableStateOf(false) }
    var veraSeasonFor by rememberSaveable { mutableStateOf<String?>(null) }
    var choices by remember(type, id) { mutableStateOf<StreamChoices?>(null) }
    // what Play was pressed for, while dx.bi's pick for it is worked out (Just press Play)
    var waitingFor by remember { mutableStateOf<String?>(null) }
    var waitingCover by remember { mutableStateOf(0) }
    var waitingFromStart by remember { mutableStateOf(false) }
    var waitingResuming by remember { mutableStateOf(false) }
    var resumeLookup by remember(type, id) { mutableStateOf(false) }
    // (M5: the system's Back while Play looks up its saved route calls the lookup off before the page goes, so its late
    // answer can't put up the cover or start the player behind the screen Back went to)
    // (a page that flies has every Back come to [onBack], which does the same: VeraTitlePage.kt)
    androidx.activity.compose.BackHandler(enabled = resumeLookup && com.notdxbi.dxbi.tv.phone.ui.shared.LocalVeraTitlePage.current == null) {
        stremio.cancelDetailResume()
        onBack()
    }
    val screenScope = androidx.compose.runtime.rememberCoroutineScope()
    // (Vera: the last stream played was a Restart's: a pick to replace it, if it won't play, starts from 0:00 too)
    var veraPlayedFromStart by remember { mutableStateOf(false) }
    // and the quality its list was opened in, for the list that comes back when it fails
    var veraPlayedQuality by remember { mutableStateOf<String?>(null) }
    // The stream list's tickets (TicketRipSpec.lean): the one on its way to the loading screen, the last one that went,
    // the stream played last with its request, and those that didn't play
    var ripping by remember { mutableStateOf<VeraTicketFlight?>(null) }
    var lastTicket by remember { mutableStateOf<java.lang.ref.WeakReference<VeraTicketFlight>?>(null) }
    var pickedPlay by remember { mutableStateOf<String?>(null) }
    var pickedRequest by remember { mutableStateOf(0) }
    var torn by remember(type, id) { mutableStateOf(emptySet<String>()) }
    // the streams are open to pick one to download ("Choose the source myself")
    var downloadMode by remember { mutableStateOf(false) }
    val downloader = rememberDownloader(stremio)
    val saved = VeraSaved.visibleDownloads(stremio)
    fun savedOf(videoId: String) = saved.firstOrNull { it.metaId == id && it.videoId == videoId }

    // (Vera: resumeVideoId is a nav argument, kept on the back-stack entry: it opens the page once. Coming back
    // to the page (Back from a cast search or another title) opens it as any title page, not on that episode
    // again, finished by now, with every addon asked again: veraActiveResumeId)
    var resumeConsumed by rememberSaveable(type, id, resumeVideoId) { mutableStateOf(false) }
    val activeResumeId = remember(type, id, resumeVideoId) { com.notdxbi.dxbi.tv.phone.veraActiveResumeId(resumeVideoId, resumeConsumed) }
    // (under a title page being pulled down, this one is only looked at: the model still holds the page on top)
    val onTop = com.notdxbi.dxbi.tv.phone.ui.shared.LocalVeraPageOnTop.current
    LaunchedEffect(type, id, activeResumeId, onTop) {
        if (!onTop) return@LaunchedEffect
        if (activeResumeId != null) {
            resumeConsumed = true
            stremio.open(type, id, activeResumeId, refreshStreams = true)
        } else {
            stremio.open(type, id)
        }
    }
    VeraNoteDwell(stremio, type, id, title.name, play)
    // scores and reviews (with the TMDB and MDBList keys from Vera settings), fetched alongside
    var reviews by remember(type, id) { mutableStateOf<Reviews?>(null) }
    // (MDBList's scores, in before the rest of the reviews: the ratings row doesn't wait for Wikipedia)
    var earlyScores by remember(type, id) { mutableStateOf<List<com.notdxbi.dxbi.tv.phone.Score>>(emptyList()) }
    var reviewsOpen by rememberSaveable(type, id) { mutableStateOf(false) }
    // (main quest #9: the ratings line fills once every source has answered, a failed one too)
    var scoresAnswered by remember(type, id) { mutableStateOf(false) }
    // (#24: a retry asks for the scores again when none came, so the page that comes back has them as a normal open does)
    var scoresAsk by remember(type, id) { mutableStateOf(0) }
    LaunchedEffect(type, id, scoresAsk) {
        val main = this
        try {
            reviews = stremio.reviews(type, id) { s -> main.launch { earlyScores = s; scoresAnswered = true } }
        } finally {
            scoresAnswered = true
        }
    }
    val scores = reviews?.scores ?: earlyScores

    // Main quest #24: neither Stremio nor Vera's own look-up could fetch this title's details (both failed, or one
    // failed and the other still hadn't answered after DetailAnswer.WAIT_MS): the page keeps the picture and says so
    // (DetailAnswerSpec.lean). Try again (or the network coming back) asks both again in place.
    var askedAt by remember(type, id) { mutableStateOf(0) }
    var waited by remember(type, id, askedAt) { mutableStateOf(false) }
    // (after Try again the page holds its failure layout, the block faded out, until the new answer is known: no
    // Play pill or action row flashes while both sources are asked again; `fresh` = a source left its old failure)
    var retrying by remember(type, id) { mutableStateOf(false) }
    var fresh by remember(type, id, askedAt) { mutableStateOf(false) }
    LaunchedEffect(type, id, askedAt) {
        if (retrying) {
            delay(VeraMotion.Dur.RefetchSettle.toLong())
            fresh = true
            delay(DetailAnswer.WAIT_MS - VeraMotion.Dur.RefetchSettle)
        } else delay(DetailAnswer.WAIT_MS)
        waited = true
    }
    val coreSrc = DetailAnswer.src(details?.state)
    val ownSrc = DetailAnswer.src(details?.nativeLoad)
    SideEffect { if (retrying && (coreSrc != DetailAnswer.Src.Failed || ownSrc != DetailAnswer.Src.Failed)) fresh = true }
    val retryHeld = retrying && DetailAnswer.retryHolds(coreSrc, ownSrc, fresh, waited)
    SideEffect { if (retrying && !retryHeld) retrying = false }
    val detailsFailed = DetailAnswer.failLayout(coreSrc, ownSrc, retryHeld, fresh, waited)
    fun retryDetails() {
        retrying = true
        if (scores.isEmpty()) {
            scoresAnswered = false
            scoresAsk++
        }
        fresh = false
        askedAt++
        stremio.retryDetails(type, id, details?.videoId ?: activeResumeId)
    }
    VeraRetryOnline(stremio, detailsFailed, type, id, onRetry = @androidx.compose.runtime.DontMemoize { retryDetails() })
    // the failure's second button: a saved copy of this title plays (a kids profile, whose rating can't be checked
    // with the details missing, gets Downloads instead); otherwise it opens Downloads
    val savedHere = remember(saved, id) { saved.filter { it.metaId == id && it.done } }
    val kidsViewer = stremio.viewer.collectAsState().value?.kids == true
    val failSecond = DetailAnswer.second(savedHere.isNotEmpty() && !kidsViewer)
    fun onFailSecond() {
        val item = savedHere.firstOrNull { it.videoId == (details?.videoId ?: activeResumeId ?: id) } ?: savedHere.firstOrNull()
        if (failSecond == DetailAnswer.Second.PlayDownloaded && item != null) VeraSaved.play(context, item) else onDownloads()
    }

    /** What Play starts: the episode they're in the middle of, else the first one */
    fun nextVideo(d: Details): Video? {
        if (!episodic) return null
        // (the one picked first: the page moves it on to the next episode after one is finished)
        return d.videos.firstOrNull { it.id == d.videoId } ?: d.videos.firstOrNull { it.id == d.resumeVideoId } ?: d.videos.firstOrNull { (it.season ?: 0) > 0 && !it.upcoming } ?: d.videos.firstOrNull()
    }

    // The streams for that episode, fetched before Play is pressed
    LaunchedEffect(details?.state, details?.metaId) {
        if (activeResumeId == null && details?.state == Load.Ready && episodic && details.videoId == null) {
            nextVideo(details)?.let { stremio.open(type, id, it.id) }
        }
    }
    val veraViewer by stremio.viewer.collectAsState()
    val isDirect = play || waitingFor != null
    var lastFetchedDetails by remember(type, id) { mutableStateOf<Details?>(null) }
    var choicesFromStart by remember(type, id, details?.videoId) { mutableStateOf<Boolean?>(null) }
    var choicesResuming by remember(type, id, details?.videoId) { mutableStateOf(false) }
    var streamRevision by remember(type, id) { mutableStateOf(0) }
    // Vera: connecting to a TV (or leaving it) picks again: the pick depends on the sound the TV plays. A list picked
    // for the other isn't used meanwhile, and a download is always the phone's.
    // ([onPhone]: "Play on phone" in the list, for this list only)
    val tvConnected = rememberCasting()
    var onPhone by remember(type, id) { mutableStateOf(false) }
    if (!tvConnected && onPhone) SideEffect { onPhone = false }
    val casting = tvConnected && !downloadMode && !onPhone
    var choicesCasting by remember(type, id) { mutableStateOf(casting) }
    // (Play with a TV connected: in which quality)
    val castChooser = remember(type, id) { com.notdxbi.dxbi.tv.phone.ui.cast.CastChooser() }
    val hideWrong: suspend (StreamOption) -> Boolean = { option ->
        val saved = stremio.veraWrongVideo(veraViewer?.id, option)
        if (saved) {
            choices = null
            lastFetchedDetails = null
            streamRevision++
        }
        saved
    }
    // dx.bi's reading of them, again as more addons answer
    LaunchedEffect(details, isDirect, waitingFromStart, waitingResuming, streamRevision, casting) {
        val d = details ?: return@LaunchedEffect
        if (d.videoId == null) return@LaunchedEffect
        val detailsChanged = d !== lastFetchedDetails || casting != choicesCasting
        if (!detailsChanged && !isDirect) return@LaunchedEffect
        val fromStart = waitingFromStart
        val resuming = waitingResuming
        val fetched = stremio.streams(immediate = isDirect, fromStart = fromStart, resuming = resuming, casting = casting)
        // (only once answered: one called off by a TV connecting is asked again)
        lastFetchedDetails = d
        choices = fetched
        choicesCasting = casting
        choicesFromStart = if (fetched != null && fetched.videoId == d.videoId) fromStart else null
        choicesResuming = fetched != null && fetched.videoId == d.videoId && resuming
    }
    // the episode picked shows in its season (back from the player, the page picks the next one
    // when the last was finished: dxbi-engine.js afterPlaying)
    // (Vera: not over a season tapped while the page settled on its first episode, nor again on coming back:
    // veraSeasonFollows)
    LaunchedEffect(details?.videoId) {
        val d = details ?: return@LaunchedEffect
        val follow = com.notdxbi.dxbi.tv.phone.veraSeasonFollows(veraSeasonFor, d.videoId, veraSeasonTapped)
        if (d.videoId != null) veraSeasonFor = d.videoId
        if (follow) d.videos.firstOrNull { it.id == d.videoId }?.season?.let { season = it }
    }
    val current = choices?.takeIf { details?.videoId != null && it.videoId == details.videoId && choicesCasting == casting }
    // (series merge, REV 205: an episode of a merged show with no streams under the show's own id is asked again, once
    // per opening of that episode, with the split series' own episode id; Stremio.openSplitStreams does nothing for
    // episodes no split covers, or when that retry is already the one on screen)
    LaunchedEffect(current?.settled, current?.items?.isEmpty(), details?.videoId) {
        val c = current ?: return@LaunchedEffect
        val vid = details?.videoId ?: return@LaunchedEffect
        if (type == "series" && c.settled && c.items.isEmpty()) stremio.openSplitStreams(type, id, vid)
    }
    val movieStreamState = remember(episodic, current) {
        if (episodic) com.notdxbi.dxbi.tv.ranking.VeraTitleMetadata.StreamState.PENDING
        else {
            val c = current
            com.notdxbi.dxbi.tv.ranking.VeraTitleMetadata.classifyStreamState(
                items = c?.items?.map {
                    com.notdxbi.dxbi.tv.ranking.VeraTitleMetadata.StreamSignal(
                        source = it.source,
                        clip = it.clip,
                        pending = it.pending,
                    )
                },
                settled = c?.settled == true,
            )
        }
    }
    var movieReleaseBadge by remember(type, id) { mutableStateOf<com.notdxbi.dxbi.tv.ranking.VeraTitleMetadata.ReleaseBadge?>(null) }

    // (Android 13 and later ask before an app shows notifications: downloads show their progress in one)
    val notifications = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestPermission()) {}

    fun play(option: StreamOption, target0: PlayTarget = PlayTarget.Player, veraManual: Boolean = false, fromStart: Boolean = false, veraEarly: Boolean = false, veraDecides: Boolean = false, ticket: VeraTicketFlight? = null) {
        if (ripping != null) return // (one is on its way: its list is only there until it's covered)
        if (!isCurrent() || veraViewer == null || (details?.vera?.block ?: if (veraViewer?.kids == true) "pending" else "no") != "no") return // (Vera: fail-closed until viewer & kids verdict confirmed)
        // (Vera: the list's "Play the best stream" row, or the same stream tapped, is Vera's own pick: its
        // link checked, a spare kept, not saved as the series' choice)
        // (for a TV Vera's own pick is the best one it can play)
        val onTv = casting && option.castable && !option.torrent
        // (with "Choose the stream myself" ticked it's the viewer's all the same: that file, and no other in its place)
        @Suppress("NAME_SHADOWING") val veraManual = veraManual && ((casting && listQuality != null) || option.index != (if (casting) current?.castPick else current?.pick))
        val target = if (downloadMode && target0 == PlayTarget.Player) PlayTarget.Download else target0
        if (target == PlayTarget.Player) com.notdxbi.dxbi.tv.playback.VeraPlayTiming.picked(veraManual) // (REV 104)
        downloadMode = false
        waitingFor = null
        castChooser.end()
        veraPlayedFromStart = fromStart && target != PlayTarget.Download
        veraPlayedQuality = listQuality
        waitingFromStart = false
        waitingResuming = false
        pickedPlay = option.play
        // (its list stays under the ticket until the loading screen has drawn over it: TicketRipSpec.lean)
        ripping = ticket?.takeIf { target == PlayTarget.Player }
        lastTicket = ripping?.let { java.lang.ref.WeakReference(it) }
        if (ripping == null) sheet = false
        if (target == PlayTarget.Download && android.os.Build.VERSION.SDK_INT >= 33 &&
            androidx.core.content.ContextCompat.checkSelfPermission(context, android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED
        ) notifications.launch(android.Manifest.permission.POST_NOTIFICATIONS)
        stremio.play(option, target, veraManual, fromStart = fromStart, veraEarly = veraEarly && !veraManual, onPhone = tvConnected && !onTv, veraDecides = veraDecides, ticket = ripping)
        pickedRequest = if (target == PlayTarget.Player) VeraStarting.current else 0
        // (another app after all: there is no loading screen)
        if (ripping != null && VeraStarting.ticket.value !== ripping) {
            ripping?.letGo(seen = false)
            ripping = null
            sheet = false
        }
        onPhone = false
    }
    // (the list is there again, with the ticket hardly gone from it: what was still to come for that doesn't close it)
    fun listAgain() {
        ripping?.letGo(seen = true)
        ripping = null
        if (wide) paneStreams = true else sheet = true
    }
    LaunchedEffect(ripping) {
        val ticket = ripping ?: return@LaunchedEffect
        kotlinx.coroutines.withTimeoutOrNull(com.notdxbi.dxbi.tv.phone.ui.shared.TicketRip.SHEET_MOST) { ticket.covered() }
        // (out of sight first, then closed: it would be seen sliding away over the ticket)
        repeat(3) { androidx.compose.runtime.withFrameNanos {} }
        if (ripping !== ticket) return@LaunchedEffect
        sheet = false
        ripping = null
        ticket.letGo(seen = false)
    }
    // (a torn one is whole again once it shows a picture, not with the tap: Back while it starts leaves it as it was)
    LaunchedEffect(Unit) {
        VeraStarting.outcomes.collect { o ->
            if (o.request == pickedRequest) pickedPlay?.let { torn = if (o.played) torn - it else torn + it }
        }
    }

    val failedDirectResumeIds = remember(type, id, resumeVideoId) { setOfNotNull(resumeVideoId) }
    var pendingDirectFallback by remember(type, id) { mutableStateOf<String?>(null) }
    val timeoutRetry = remember(type, id) { com.notdxbi.dxbi.tv.phone.ui.detail.DetailTimeoutRetry() }

    fun start(videoId: String?, fromStart: Boolean = false, allowDirect: Boolean = true) {
        if (resumeLookup || !isCurrent()) return // (nothing starts once the page is leaving)
        // (Vera: only a kids profile's unconfirmed rating holds a download; streams also wait for the profile)
        if ((details?.vera?.block ?: if (veraViewer?.kids == true) "pending" else "no") != "no") return
        if (veraViewer?.kids == true && details?.vera == null) return
        val target = videoId ?: details?.videoId ?: id
        // (with a TV connected the viewer is asked first: a quality, or the list, which says what plays there and how)
        val justPlay = (current?.takeIf { it.videoId == target }?.justPlay ?: stremio.justPressPlay()) && !tvConnected
        val hasResumePosition = (details?.resumeMs ?: 0L) > 0L && (!episodic || target == details?.resumeVideoId)
        val knownResume = (!episodic || details?.state != Load.Ready) &&
            stremio.continueWatching.value.any { it.title.id == id && it.progress > 0f && (!episodic || it.videoId == target) }
        val chooseResumeStream = !justPlay && !fromStart && (hasResumePosition || knownResume)
        val download = savedOf(target)?.takeIf { it.done }
        if (download != null && !com.notdxbi.dxbi.tv.Cast.connected(context)) {
            VeraSaved.play(context, download, fromStart = fromStart)
            return
        }
        if (veraViewer == null) return // (fail-closed: Stremio.refreshExtras asks for the profiles again)
        com.notdxbi.dxbi.tv.playback.VeraPlayTiming.tapIfIdle("title") // (REV 104; a direct Play's tap is already counting)
        if (allowDirect && justPlay && !fromStart && resumeToken == 0 && target !in failedDirectResumeIds &&
            hasResumePosition && download == null && stremio.canResumeDirectly() &&
            // (not nearly finished: the same 90% rule as Home's Continue Watching and the page's veraResuming)
            com.notdxbi.dxbi.tv.phone.veraCanDirectResume(details?.resumeMs ?: 0L, details?.durationMs ?: 0L)
        ) {
            val viewerAtTap = stremio.viewer.value?.id
            resumeLookup = true
            screenScope.launch {
                val outcome = try {
                    stremio.tryVeraResumeFromDetail(title, target, isCurrent)
                } finally {
                    resumeLookup = false
                }
                // (SUPERSEDED: a newer Play, another viewer or Back owns the screen; no second play on top of it)
                if (outcome == com.notdxbi.dxbi.tv.phone.VeraDetailResume.FALLBACK && viewerAtTap == stremio.viewer.value?.id) {
                    pendingDirectFallback = target
                }
            }
            return
        }
        if (episodic && videoId != null && videoId != details?.videoId) stremio.open(type, id, videoId)
        downloadMode = false
        waitingFromStart = fromStart
        waitingResuming = chooseResumeStream
        waitingFor = target
        // Vera: Just press Play: the screen between Play and the player, not the stream list (that opens when
        // the viewer is to pick: below). (The list's sheet is a window of its own: closed as the player
        // opened, it could stop the app.)
        val veraPicks = !justPlay
        listQuality = null // (a side list still open starts over in the quality tapped next, the same one too)
        if (tvConnected) castChooser.ask() else if (wide) paneStreams = true else if (veraPicks) sheet = true
        waitingCover = if (veraPicks) {
            VeraStarting.end()
            0
        } else {
            VeraStarting.begin(
                what = "Finding streams…",
                instant = VeraStarting.isCurrent(resumeToken),
                titleName = title.name.ifBlank { null },
                backdropUrl = title.background ?: title.poster,
                onRetry = { timeoutRetry.trigger(videoId, fromStart) },
            )
        }
    }

    // the stream list for one episode (or the film), where a tap downloads instead of playing
    LaunchedEffect(pendingDirectFallback) {
        val fallbackTarget = pendingDirectFallback ?: return@LaunchedEffect
        pendingDirectFallback = null
        start(fallbackTarget, fromStart = false, allowDirect = false)
    }
    downloader.onChoose = { videoId ->
        if (episodic && videoId != details?.videoId) stremio.open(type, id, videoId)
        waitingFor = null
        waitingResuming = false
        downloadMode = true
        listQuality = null
        if (wide) paneStreams = true else sheet = true
    }
    fun downloadVideos(videoIds: List<String>, detail: String) = downloader.request(type, id, videoIds, title.name, detail)

    fun waitingMatches(c: StreamChoices?): Boolean =
        c != null && (waitingFor == c.videoId || (!episodic && waitingFor == id && !c.videoId.isNullOrEmpty() && (details?.videoId == null || details.videoId == c.videoId)))

    val tvName = com.notdxbi.dxbi.tv.phone.ui.cast.rememberCastDevice()
    val pickerTv = if (tvConnected && !downloadMode) StreamPickerTv(tvName, onPhone) { onPhone = !onPhone } else null
    val pickerChoices = current?.takeIf { waitingFor == null || (waitingMatches(it) && (!waitingResuming || choicesResuming)) }

    // P4-4c: if Play started on a non-canonical non-episodic title before Core resolved defaultVideoId,
    // promote waitingFor from the meta ID to the guessed videoId once details or choices arrive.
    LaunchedEffect(waitingFor, details?.videoId, current?.videoId, episodic) {
        if (episodic || waitingFor != id) return@LaunchedEffect
        val resolved = details?.videoId?.takeIf { it.isNotEmpty() && it != id }
            ?: current?.videoId?.takeIf { it.isNotEmpty() && it != id }
        if (resolved != null) waitingFor = resolved
    }

    com.notdxbi.dxbi.tv.phone.ui.detail.DetailWaitingEffects(
        waitingFor = waitingFor,
        waitingCover = waitingCover,
        waitingFromStart = waitingFromStart,
        current = current,
        choicesFromStart = choicesFromStart,
        wide = wide,
        allowed = veraViewer != null && (details?.vera?.block ?: if (veraViewer?.kids == true) "pending" else "no") == "no",
        waitingMatches = @androidx.compose.runtime.DontMemoize { waitingMatches(it) },
        onPlay = @androidx.compose.runtime.DontMemoize { option, fromStart, early -> play(option, fromStart = fromStart, veraEarly = early) },
        onOpenSheet = { sheet = true },
        onCancelled = {
            waitingFor = null
            waitingCover = 0
            waitingFromStart = false
            waitingResuming = false
            sheet = false
            ripping?.letGo(seen = true)
            ripping = null
            // (Back while a stream from the list was starting: the list again, to pick another)
            val back = VeraStarting.cancelledTicket
            if (back != null && back === lastTicket?.get()) {
                lastTicket = null
                waitingFromStart = veraPlayedFromStart
                listQuality = veraPlayedQuality
                listAgain()
            }
        },
        retry = timeoutRetry,
        onTimeoutRetry = @androidx.compose.runtime.DontMemoize { videoId, fromStart ->
            choices = null
            lastFetchedDetails = null
            choicesFromStart = null
            choicesResuming = false
            streamRevision++
            // (a film's own video isn't known yet: null, so the core works it out as it did the first time)
            stremio.retryStreams(type, id, videoId ?: details?.videoId)
            start(videoId, fromStart = fromStart, allowDirect = false)
        },
    )
    com.notdxbi.dxbi.tv.phone.ui.cast.CastChooserHost(
        castChooser, tvConnected, pickerChoices?.takeIf { choicesFromStart == waitingFromStart }, castChooserLine(title.name, details, waitingFor, episodic), tvName,
        // (for the TV by name: when it drops just then, nothing plays on the phone instead)
        onCast = { play(it, PlayTarget.Cast, fromStart = waitingFromStart, veraDecides = true) },
        onList = {
            listQuality = it
            if (wide) paneStreams = true else sheet = true
        },
        onClose = { waitingFor = null },
    )
    // Vera: Restart is for the pick it was pressed for: with the list closed and nothing waiting (Back on the
    // sheet, the side list closed, Starting called off), the next stream picked resumes again
    LaunchedEffect(waitingFor, sheet, paneStreams) {
        if (!sheet && !paneStreams) {
            onPhone = false
            listQuality = null
        }
        if (waitingFor == null && !sheet && !paneStreams) {
            waitingFromStart = false
            waitingResuming = false
        }
    }

    // Vera: a stream the viewer picked couldn't play: the list opens again to pick another
    val veraDetailsNow by androidx.compose.runtime.rememberUpdatedState(details)
    val veraWideNow by androidx.compose.runtime.rememberUpdatedState(wide)
    LaunchedEffect(Unit) {
        stremio.veraPickFailed.collect { videoId ->
            if (videoId != veraDetailsNow?.videoId) return@collect
            castChooser.end()
            waitingFor = null
            waitingResuming = false
            waitingFromStart = veraPlayedFromStart // (Vera: after a Restart, its replacement from 0:00 too)
            listQuality = veraPlayedQuality
            downloadMode = false
            com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting.end()
            ripping?.letGo(seen = true)
            ripping = null
            if (veraWideNow) paneStreams = true else sheet = true
        }
    }

    // (Vera: kept with the page: play=true stays on its back-stack entry, so coming back played it again)
    var autoPlayed by rememberSaveable(type, id) { mutableStateOf(false) }
    // (REV 104: a direct Play, Home's billboard: timed from here, as the page opens)
    remember(type, id) { if (play) com.notdxbi.dxbi.tv.playback.VeraPlayTiming.tap("direct"); 0 }
    val isCanonicalMovie = remember(type, id) { stremio.isCanonicalMovieId(type, id) }
    LaunchedEffect(play, resumeToken, details?.state, details?.vera?.block, veraViewer?.kids) {
        if (!play || autoPlayed) return@LaunchedEffect
        if (resumeToken > 0 && !VeraStarting.isCurrent(resumeToken)) {
            autoPlayed = true
            return@LaunchedEffect
        }
        if (resumeToken > 0 && (details?.state == Load.Err || details?.vera?.block?.let { it != "no" && it != "pending" } == true)) {
            VeraStarting.end()
            autoPlayed = true
            return@LaunchedEffect
        }
        if (resumeToken > 0 && details?.vera?.block == "pending") return@LaunchedEffect
        if (resumeToken > 0 && (veraViewer == null || (veraViewer?.kids == true && details?.vera == null))) return@LaunchedEffect
        val kidsSafe = veraViewer != null && veraViewer?.kids == false
        val ready = details?.state == Load.Ready || (isCanonicalMovie && kidsSafe)
        if (ready) {
            autoPlayed = true
            start(activeResumeId ?: if (details?.state == Load.Ready) nextVideo(details)?.id else id, allowDirect = false)
        }
    }

    val episode = details?.videos?.firstOrNull { it.id == details.videoId }
    val episodeLine = episode?.let { episodeLabel(it) }

    // Vera: a title a kids profile isn't rated for (or while that's looked up): "Not for <name>", as on
    // the computer, and nothing plays
    details?.vera?.takeIf { it.block != "no" }?.let { v ->
        VeraNotFor(stremio, title, v, onBack)
        return
    }

    // upright: once the picture has scrolled away, a solid bar with the title takes the back and
    // cast buttons (they floated over the episodes before)
    val listState = androidx.compose.foundation.lazy.rememberLazyListState()
    var activeListState by remember(listState) { mutableStateOf(listState) }
    com.notdxbi.dxbi.tv.phone.ui.shared.VeraTitlePageList(activeListState)
    val veraBarClearPx = with(androidx.compose.ui.platform.LocalDensity.current) { WindowInsets.safeDrawing.getTop(this) + 185.dp.toPx() }
    val pastHeader by remember(veraBarClearPx) { androidx.compose.runtime.derivedStateOf { activeListState.firstVisibleItemIndex > 0 || activeListState.layoutInfo.visibleItemsInfo.firstOrNull()?.let { it.offset + it.size <= veraBarClearPx } == true } }
    // (under reduced motion the bar comes and goes at once)
    val veraCalm = VeraCalm.current()
    val barAlpha by androidx.compose.animation.core.animateFloatAsState(
        if (pastHeader && !wide) 1f else 0f,
        if (veraCalm) androidx.compose.animation.core.snap<Float>() else VeraMotion.softSpring,
        label = "bar",
    )

    Box(Modifier.fillMaxSize().then(com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.ground())) {
        // (one call for upright and sideways, each a page of its own: turning the phone starts it afresh, as two calls did)
        androidx.compose.runtime.key(wide) {
            val streamsPane: (@Composable () -> Unit)? = if (!wide) null else {
                {
                    StreamPicker(pickerChoices, if (episodic) episodeLine else "Streams", if (downloadMode) "Tap a stream to download it" else null, onPlay = { s, ticket -> play(s, veraManual = true, fromStart = waitingFromStart, ticket = ticket) }, modifier = Modifier.fillMaxSize(), onPlayIn = { o, t -> play(o, t, veraManual = true, fromStart = waitingFromStart) }, downloading = downloadMode, releaseBadge = if (!episodic) movieReleaseBadge else null, onWrongVideo = hideWrong, tv = pickerTv, startQuality = listQuality, ticketName = title.name, torn = torn, busy = { ripping != null })
                }
            }
            if (!episodic) {
                // Vera: a film's page (VeraFilmPage.kt)
                VeraFilmPage(
                    logos, stremio, title, shown, scores, listState,
                    VeraFilmDownload(savedOf(id), downloader.busy) { downloadVideos(listOf(id), "Film") },
                    reviewsOpen, onReviews = { reviewsOpen = !reviewsOpen }, onPlay = { start(null) },
                    onRestart = { start(null, fromStart = true) },
                    onStreams = { downloadMode = false; waitingFor = null; listQuality = null; if (wide) paneStreams = true else sheet = true },
                    onSearch = onSearch, onOpenSearchGrid = onOpenSearchGrid, onOpen = onOpen,
                    wide = wide, paneStreams = paneStreams,
                    onCloseStreams = { paneStreams = false; waitingFor = null; downloadMode = false },
                    playBusy = resumeLookup,
                    failed = detailsFailed, failHeld = retryHeld, onRetryDetails = { retryDetails() }, failSecond = failSecond, onFailSecond = { onFailSecond() }, scoresAnswered = scoresAnswered,
                    streamState = movieStreamState,
                    onReleaseBadge = { movieReleaseBadge = it },
                    streamsPane = streamsPane,
                ) {
                    VeraReviews(reviews)
                }
            } else {
                VeraSeriesPage(
                    logos, stremio, title, shown, scores, listState,
                    details?.let { nextVideo(it) }, season, { season = it; veraSeasonTapped = true }, @androidx.compose.runtime.DontMemoize { savedOf(it) }, downloader.busy, @androidx.compose.runtime.DontMemoize { ids, detail -> downloadVideos(ids, detail) },
                    openSeason = openSeason,
                    reviewsOpen, { reviewsOpen = !reviewsOpen }, { start(it) }, { start(it, fromStart = true) },
                    onStreams = {
                        details?.let { nextVideo(it) }?.let { v -> if (details?.videoId != v.id) stremio.open(type, id, v.id) }
                        downloadMode = false; waitingFor = null; listQuality = null; if (wide) paneStreams = true else sheet = true
                    }, onEpisodeStreams = { vid ->
                        if (details?.videoId != vid) stremio.open(type, id, vid)
                        downloadMode = false; waitingFor = null; listQuality = null; if (wide) paneStreams = true else sheet = true
                    }, onSearch = onSearch, onOpenSearchGrid = onOpenSearchGrid, onOpen = onOpen,
                    wide = wide, paneStreams = paneStreams,
                    onCloseStreams = { paneStreams = false; waitingFor = null; downloadMode = false },
                    playBusy = resumeLookup,
                    failed = detailsFailed, failHeld = retryHeld, onRetryDetails = { retryDetails() }, failSecond = failSecond, onFailSecond = { onFailSecond() }, scoresAnswered = scoresAnswered,
                    onActiveListState = { activeListState = it },
                    streamsPane = streamsPane,
                ) {
                    VeraReviews(reviews)
                }
            }
        }

        VeraDetailBar(title.name, { barAlpha }, wide, onBack)
    }

    if (sheet && !wide) {
        // (like the app's other sheets: the raised surface, open all the way at once)
        val state = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        ModalBottomSheet(onDismissRequest = { sheet = false; waitingFor = null; downloadMode = false }, sheetState = state, containerColor = Dx.Surface, dragHandle = { com.notdxbi.dxbi.tv.phone.ui.shared.VeraSheetHandle() }) {
            // (Material's sheet can drop its opening when the list is laid out again halfway, as after a stream that didn't play: it then stays
            // below the screen, over the page. One the viewer closes is gone well before this looks)
            LaunchedEffect(state) {
                while (state.currentValue == androidx.compose.material3.SheetValue.Hidden) {
                    kotlinx.coroutines.delay(500)
                    if (state.currentValue == androidx.compose.material3.SheetValue.Hidden && state.targetValue == androidx.compose.material3.SheetValue.Hidden) launch { state.show() }.join()
                }
            }
            // (Back, or a tap beside it, just after a stream was picked: the list still has the screen and closes, and the stream with it)
            LaunchedEffect(ripping) {
                if (ripping == null) return@LaunchedEffect
                androidx.compose.runtime.snapshotFlow { state.targetValue }.first { it == androidx.compose.material3.SheetValue.Hidden }
                lastTicket = null // (closed for good: that Back doesn't open it again)
                VeraStarting.cancel()
            }
            StreamPicker(
                pickerChoices,
                if (downloadMode) "Download: tap a stream" else title.name,
                if (downloadMode) listOfNotNull(title.name, episodeLine).joinToString(" · ") else episodeLine,
                onPlay = { s, ticket -> play(s, veraManual = true, fromStart = waitingFromStart, ticket = ticket) },
                onPlayIn = { o, t -> play(o, t, veraManual = true, fromStart = waitingFromStart) },
                downloading = downloadMode,
                releaseBadge = if (!episodic) movieReleaseBadge else null,
                onWrongVideo = hideWrong,
                tv = pickerTv,
                startQuality = listQuality,
                ticketName = title.name,
                torn = torn,
                busy = { ripping != null },
                modifier = Modifier.fillMaxWidth().heightIn(max = if (casting) (LocalConfiguration.current.screenHeightDp * .82f).dp - 28.dp else 680.dp),
                bottom = 24.dp + WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding(),
            )
        }
    }
}

/** What Play was pressed for, in the question that comes with a TV: "The Glass Harbor · S1 E3 · Low Tide" */
private fun castChooserLine(name: String, details: Details?, videoId: String?, episodic: Boolean): String {
    // (the page can still be on the episode before)
    val episode = if (episodic) details?.videos?.firstOrNull { it.id == (videoId ?: details.videoId) }?.let { episodeLabel(it) } else null
    return listOf(name, episode).filter { !it.isNullOrBlank() }.joinToString(" · ")
}

/** Notes how long the viewer stayed on this title's page (not one opened to play at once) */
@Composable
private fun VeraNoteDwell(stremio: Stremio, type: String, id: String, name: String, play: Boolean) {
    val veraDwellName by androidx.compose.runtime.rememberUpdatedState(name)
    val veraLifecycle = androidx.lifecycle.compose.LocalLifecycleOwner.current.lifecycle
    androidx.compose.runtime.DisposableEffect(type, id, play, veraLifecycle) {
        if (play || (type != "movie" && type != "series") || !id.startsWith("tt")) {
            onDispose { }
        } else {
            val viewerId = stremio.viewer.value?.id
            var foregroundMs = 0L
            var resumedAt = if (veraLifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED)) android.os.SystemClock.elapsedRealtime() else 0L
            val observer = androidx.lifecycle.LifecycleEventObserver { _, event ->
                when (event) {
                    androidx.lifecycle.Lifecycle.Event.ON_RESUME -> if (resumedAt == 0L) resumedAt = android.os.SystemClock.elapsedRealtime()
                    androidx.lifecycle.Lifecycle.Event.ON_PAUSE, androidx.lifecycle.Lifecycle.Event.ON_STOP -> if (resumedAt > 0L) {
                        foregroundMs += android.os.SystemClock.elapsedRealtime() - resumedAt
                        resumedAt = 0L
                    }
                    else -> {}
                }
            }
            veraLifecycle.addObserver(observer)
            onDispose {
                veraLifecycle.removeObserver(observer)
                if (resumedAt > 0L) foregroundMs += android.os.SystemClock.elapsedRealtime() - resumedAt
                if (viewerId != null && foregroundMs >= 400L) {
                    stremio.veraNoteDwell(viewerId, type, id, veraDwellName, foregroundMs)
                }
            }
        }
    }
}

/** Details that couldn't be fetched while offline (also with a saved page up): [onRetry] once, when the network comes back */
@Composable
private fun VeraRetryOnline(stremio: Stremio, failed: Boolean, type: String, id: String, onRetry: () -> Unit) {
    val context = LocalContext.current
    val retryNow by androidx.compose.runtime.rememberUpdatedState(onRetry)
    val detailsViewerId = stremio.viewer.collectAsState().value?.id
    val again = stremio.veraStale.collectAsState().value == type to id || failed
    androidx.compose.runtime.DisposableEffect(again, type, id, detailsViewerId) {
        val cm = context.applicationContext.getSystemService(android.net.ConnectivityManager::class.java)
        val online = cm?.activeNetwork?.let { cm.getNetworkCapabilities(it) }
            ?.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true
        if (!again || cm == null || online) return@DisposableEffect onDispose {}
        val main = android.os.Handler(android.os.Looper.getMainLooper())
        val disposed = java.util.concurrent.atomic.AtomicBoolean(false)
        val fired = java.util.concurrent.atomic.AtomicBoolean(false)
        val callback = object : android.net.ConnectivityManager.NetworkCallback() {
            override fun onCapabilitiesChanged(network: android.net.Network, caps: android.net.NetworkCapabilities) {
                if (caps.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_VALIDATED) && fired.compareAndSet(false, true)) {
                    main.post { if (!disposed.get() && stremio.viewer.value?.id == detailsViewerId) retryNow() }
                }
            }
        }
        val registered = runCatching { cm.registerDefaultNetworkCallback(callback) }.isSuccess
        onDispose {
            disposed.set(true)
            main.removeCallbacksAndMessages(null)
            if (registered) runCatching { cm.unregisterNetworkCallback(callback) }
        }
    }
}

/** The bar over the page: Back and Cast on their own, then the title too once the picture has scrolled away ([alpha]) */
@Composable
private fun VeraDetailBar(name: String, alpha: () -> Float, wide: Boolean, onBack: () -> Unit) {
    val barAlpha = alpha()
    // (TalkBack: the bar is drawn over the page but read first, Back before the title's details, not after Try again)
    Row(
        com.notdxbi.dxbi.tv.phone.ui.shared.rememberVeraFacts(rises = false).semantics { isTraversalGroup = true; traversalIndex = -1f }.fillMaxWidth().then(com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.ground(barAlpha)).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal)).padding(start = 0.dp, end = VeraSpace.sm, top = VeraSpace.sm, bottom = VeraSpace.sm), // (Back: ScreenTitle's place)
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // (the circle inside the button: around it, the button's 48 dp of touch draws it bigger than Cast's and off its place)
        com.notdxbi.dxbi.tv.phone.ui.shared.VeraBackButton(onBack) {
            Box(Modifier.size(40.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.5f * (1f - barAlpha))), contentAlignment = Alignment.Center) {
                Icon(VeraUiIcons.ArrowBack, contentDescription = "Back", tint = Color.White)
            }
        }
        Text(
            name, color = Dx.Text.copy(alpha = barAlpha), style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis,
            // (until the bar fills in, its title is invisible and the page's own title says it: not read twice)
            modifier = Modifier.weight(1f).padding(horizontal = VeraSpace.sm).then(if (barAlpha < 0.5f) Modifier.clearAndSetSemantics {} else Modifier),
        )
        // (a 40 dp circle drawn in the button's own 48 dp: the whole 48 takes the tap; UX audit #10)
        if (!wide) CastButton(Modifier.drawBehind { drawCircle(Color.Black.copy(alpha = 0.5f * (1f - barAlpha)), radius = 20.dp.toPx()) })
    }
}

/** What the page's Reviews opens to */
@Composable
private fun VeraReviews(r: Reviews?) {
    when {
        r == null -> Text("Gathering reviews…", color = Dx.Muted, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(Gutter, VeraSpace.lg))
        r.critics.isEmpty() && r.audience.isEmpty() && r.audienceProblem == null && r.problem == null ->
            Text("No reviews found for this one yet." + if ("tmdb" in r.missing) " A TMDB key in Vera settings adds audience reviews." else "",
                color = Dx.Muted, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(Gutter, VeraSpace.lg))
        else -> ReviewsSection(r)
    }
}

// Vera: what a kids profile sees of a title it isn't rated for: Go back, or Allow with PIN (the parental
// PIN, when one is set; the title is then let through for every kids profile, as on the computer). One the
// profile hid itself ("hidden") offers Unhide instead: letting it through wouldn't show it, and once it's
// unhidden its rating still decides.
@Composable
private fun VeraNotFor(stremio: Stremio, t: Title, v: com.notdxbi.dxbi.tv.phone.VeraTitle, onBack: () -> Unit) {
    val type = t.type
    val id = t.id
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    val context = LocalContext.current
    var asking by remember { mutableStateOf(false) }
    // (a problem while the PIN dialog is open is said inside it, under the field: a snackbar would sit under its scrim)
    var pinError by remember { mutableStateOf<String?>(null) }
    fun allow(pin: String?) {
        scope.launch {
            val r = stremio.veraAllow(type, id, pin)
            fun problem(text: String) { if (asking) pinError = text else VeraNotice.say(context, text) }
            when {
                r == null -> problem("That didn't work. Try again.")
                r.optBoolean("needPin") -> { pinError = null; asking = true }
                r.optBoolean("wrongPin") -> problem("That isn't the parental PIN.")
                else -> { asking = false; pinError = null }
            }
        }
    }
    Box(Modifier.fillMaxSize().then(com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.ground()).windowInsetsPadding(WindowInsets.safeDrawing), contentAlignment = Alignment.Center) {
        Column(Modifier.padding(VeraSpace.xxxl), horizontalAlignment = Alignment.CenterHorizontally) {
            if (v.block == "pending") {
                VeraCinemaArc(size = 32.dp, color = VeraTokens.BrandAmber, strokeWidth = 2.5.dp)
                Spacer(Modifier.height(VeraSpace.lg))
                Text("Checking what this title is rated…", color = Dx.Muted, style = MaterialTheme.typography.bodyMedium)
            } else if (v.block == "hidden") {
                Text("Hidden on ${v.viewer}", color = Dx.Text, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(VeraSpace.sm))
                Text("This title was hidden on this profile.", color = Dx.Muted, style = MaterialTheme.typography.bodyMedium)
            } else {
                Text("Not for ${v.viewer}", color = Dx.Text, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(VeraSpace.sm))
                Text("This title isn't rated for this profile.", color = Dx.Muted, style = MaterialTheme.typography.bodyMedium)
            }
            Spacer(Modifier.height(VeraSpace.xxl))
            Row(horizontalArrangement = Arrangement.spacedBy(VeraSpace.md)) {
                Button(modifier = Modifier.veraPress(0.97f), onClick = onBack, colors = ButtonDefaults.buttonColors(containerColor = VeraTokens.LightSurface, contentColor = VeraTokens.OnLight), shape = RoundedCornerShape(VeraRadius.Small)) { Text("Go back") }
                if (v.block == "yes") Button(modifier = Modifier.veraPress(0.97f), onClick = { allow(null) }, colors = ButtonDefaults.buttonColors(containerColor = Dx.Raised, contentColor = Dx.Text), shape = RoundedCornerShape(VeraRadius.Small)) { Text("Allow with PIN") }
                if (v.block == "hidden") Button(modifier = Modifier.veraPress(0.97f), onClick = {
                    scope.launch { if (stremio.veraHide(t) != false) com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice.say(context, "That didn't work. Try again.") }
                }, colors = ButtonDefaults.buttonColors(containerColor = Dx.Raised, contentColor = Dx.Text), shape = RoundedCornerShape(VeraRadius.Small)) { Text("Unhide") }
            }
        }
    }
    if (asking) PinDialog("Let ${v.viewer} watch this?", error = pinError, onCancel = { asking = false; pinError = null }) { pin -> allow(pin) }
}

@Composable
internal fun SeasonPicker(seasons: List<Int>, current: Int?, onPick: (Int) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box(Modifier.padding(horizontal = Gutter, vertical = VeraSpace.md)) {
        Row(
            Modifier.veraPress(0.95f, enabled = seasons.size > 1).clip(RoundedCornerShape(VeraRadius.Small)).background(Dx.Raised).clickable(enabled = seasons.size > 1) { open = true }.padding(horizontal = VeraSpace.lg, vertical = VeraSpace.sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(seasonName(current), color = Dx.Text, style = MaterialTheme.typography.labelLarge)
            if (seasons.size > 1) Icon(VeraUiIcons.ChevronDown, contentDescription = null, tint = Dx.Text)
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            seasons.forEach { s -> VeraChoiceItem(seasonName(s), s == current) { open = false; onPick(s) } }
        }
    }
}

/** The season picker, with Download season beside it (the episodes out so far that aren't saved yet) */
@Composable
internal fun SeasonBar(
    seasons: List<Int>, shown: Int?, videos: List<Video>, saved: (String) -> com.notdxbi.dxbi.tv.Downloads.Item?, busy: String?,
    onPick: (Int) -> Unit, iconOnly: Boolean = false, onDownload: (List<String>) -> Unit,
) {
    val out = videos.filter { it.season == shown && !it.upcoming }
    val missing = out.filter { v -> saved(v.id)?.let { it.failed } ?: true }.map { it.id }
    Row(verticalAlignment = Alignment.CenterVertically) {
        if (!iconOnly) SeasonPicker(seasons, shown, onPick)
        if (!iconOnly) Spacer(Modifier.weight(1f))
        if (out.isNotEmpty()) Row(
            Modifier.padding(end = Gutter).veraPress(0.95f, enabled = missing.isNotEmpty() && busy == null).clip(VeraRadius.Pill).border(1.dp, Dx.Line, VeraRadius.Pill)
                .clickable(enabled = missing.isNotEmpty() && busy == null) { onDownload(missing) }.padding(horizontal = VeraSpace.md, vertical = VeraSpace.sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(if (missing.isEmpty()) VeraUiIcons.Check else VeraUiIcons.Download, contentDescription = if (missing.isEmpty()) "Season downloaded" else if (missing.size < out.size) "Download the other ${missing.size}" else "Download season", tint = Dx.Text, modifier = Modifier.size(18.dp))
            if (!iconOnly) Spacer(Modifier.width(VeraSpace.sm))
            if (!iconOnly) Text(
                when {
                    busy != null -> busy
                    missing.isEmpty() -> "Season downloaded"
                    missing.size < out.size -> "Download the other ${missing.size}"
                    else -> "Download season"
                },
                color = Dx.Text, style = MaterialTheme.typography.labelMedium, maxLines = 1,
            )
        }
    }
}

// ---------------------------------------------------------------------------------------------------
// Reviews (dx.bi's Reviews: Wikipedia, TMDB audience reviews)

@Composable
private fun ReviewsSection(r: Reviews) {
    val context = LocalContext.current
    var reading by remember { mutableStateOf<Review?>(null) }
    var criticsOpen by remember { mutableStateOf(false) }
    Column(Modifier.padding(top = VeraSpace.xl)) {
        Text("Reviews", style = MaterialTheme.typography.titleMedium, color = Dx.Text, modifier = Modifier.padding(horizontal = Gutter))
        if (r.critics.isNotEmpty()) {
            Column(Modifier.padding(horizontal = Gutter, vertical = VeraSpace.md).clip(RoundedCornerShape(VeraRadius.Control)).background(com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.card()).clickable { criticsOpen = !criticsOpen }.padding(VeraSpace.lg)) {
                Text("What critics said", color = Dx.Muted, style = MaterialTheme.typography.labelMedium)
                Spacer(Modifier.height(VeraSpace.sm))
                Text(r.critics.joinToString("\n\n"), color = Dx.Text, style = MaterialTheme.typography.bodyMedium, maxLines = if (criticsOpen) Int.MAX_VALUE else 5, overflow = TextOverflow.Ellipsis)
                val wikiUrl = r.criticsUrl?.takeIf(::isWikipediaCriticsUrl)
                if (criticsOpen && wikiUrl != null) Text(
                    "Read more on Wikipedia",
                    color = Dx.Text,
                    // (a link, not a selection: neutral ink, underlined, per DESIGN.md)
                    style = MaterialTheme.typography.labelMedium.copy(textDecoration = androidx.compose.ui.text.style.TextDecoration.Underline),
                    modifier = Modifier.padding(top = VeraSpace.sm).veraPress(0.95f).clickable {
                        runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(wikiUrl))) }
                    },
                )
            }
        }
        if (r.audience.isNotEmpty()) {
            Text("Audience reviews · TMDB", color = Dx.Muted, style = MaterialTheme.typography.labelMedium, modifier = Modifier.padding(start = Gutter, top = VeraSpace.sm, bottom = VeraSpace.sm))
            LazyRow(contentPadding = PaddingValues(horizontal = Gutter), horizontalArrangement = Arrangement.spacedBy(VeraSpace.md)) {
                items(r.audience) { review ->
                    Column(Modifier.width(270.dp).heightIn(min = 150.dp).clip(RoundedCornerShape(VeraRadius.Control)).background(com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.card()).clickable { reading = review }.padding(VeraSpace.lg)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(review.author, color = Dx.Text, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                            review.rating?.let { Text("${"%.0f".format(it)}/10", color = Dx.Imdb, style = MaterialTheme.typography.labelMedium) }
                        }
                        Spacer(Modifier.height(VeraSpace.sm))
                        Text(review.text, color = Dx.Muted, style = MaterialTheme.typography.bodySmall, maxLines = 6, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }
        val notes = listOfNotNull(
            r.audienceProblem?.let { "$it. Check the TMDB key in Vera settings." },
            r.problem?.let { "$it, so these scores come from Wikidata." },
        )
        notes.forEach { Text(it, color = Dx.Faint, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = Gutter, vertical = VeraSpace.xs)) }
        val credits = listOfNotNull(
            r.scoresFrom?.let { "Scores from $it" },
            if (r.critics.isNotEmpty()) "Summary from Wikipedia (CC BY-SA)" else null,
            if (r.audience.isNotEmpty()) "This product uses the TMDB API but is not endorsed or certified by TMDB" else null,
        )
        if (credits.isNotEmpty()) Text(credits.joinToString(" · "), color = Dx.Faint, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = Gutter, vertical = VeraSpace.md))
    }

    reading?.let { review ->
        VeraDialog(
            title = review.author + (review.rating?.let { " · ${"%.0f".format(it)}/10" } ?: ""),
            onDismiss = { reading = null },
            confirmLabel = "Close",
            onConfirm = { reading = null },
            dismissLabel = null,
        ) {
            LazyColumn(Modifier.heightIn(max = 460.dp)) { item { Text(review.text, color = Dx.Text, style = MaterialTheme.typography.bodyMedium) } }
        }
    }
}
