package com.notdxbi.dxbi.tv.phone.ui.detail

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import com.notdxbi.dxbi.tv.phone.ui.veraUniqueKeys
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.Downloads
import com.notdxbi.dxbi.tv.playback.VeraPlayerPrefs
import com.notdxbi.dxbi.tv.phone.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject
import com.notdxbi.dxbi.tv.phone.ui.Art
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.Gutter
import com.notdxbi.dxbi.tv.phone.ui.ProgressLine
import com.notdxbi.dxbi.tv.phone.ui.SeasonBar
import com.notdxbi.dxbi.tv.phone.ui.airDate
import com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved
import com.notdxbi.dxbi.tv.phone.ui.seasonName
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraChoiceItem
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSheetHandle
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPosterWidth
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

private val EPISODE_RUNTIME_RE = Regex("\\d+")

/**
 * Portrait & landscape episodic page (Show Starter → Inline Season Expansion + 2 swipeable tabs).
 * DetailScreen owns playback, streams and the quality-first downloader; VeraFilmPage supplies the shared
 * hero, dual ambient backdrop, 4-circle bar, Network pills, More/Reviews/About sheets, and split landscape pane.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun VeraSeriesPage(
    logos: VeraPageLogos,
    stremio: Stremio, title: Title, details: Details?, scores: List<Score>, listState: LazyListState,
    next: Video?, season: Int?, onSeason: (Int) -> Unit,
    saved: (String) -> Downloads.Item?, busy: String?, onDownload: (List<String>, String) -> Unit,
    /** Series merge (REV 205): opened through a split series (Search's "Season 7" card, a Library item saved under
     *  the split), the page opens straight on [season]'s episodes instead of the seasons shelf */
    openSeason: Boolean = false,
    reviewsOpen: Boolean, onReviews: () -> Unit, onPlay: (String) -> Unit, onRestart: (String) -> Unit = onPlay,
    onStreams: () -> Unit,
    onEpisodeStreams: (String) -> Unit = { onStreams() },
    onSearch: (String) -> Unit,
    onOpenSearchGrid: (JSONObject) -> Unit = {},
    onOpen: (Title) -> Unit = {},
    wide: Boolean = false,
    paneStreams: Boolean = false,
    onCloseStreams: (() -> Unit)? = null,
    streamsPane: (@Composable () -> Unit)? = null,
    /** Play's saved route is being looked up: the Play pill shows a spinner (VeraFilmPage) */
    playBusy: Boolean = false,
    /** What was found for the episode that's picked (VeraFilmPage) */
    streamState: com.notdxbi.dxbi.tv.ranking.VeraTitleMetadata.StreamState = com.notdxbi.dxbi.tv.ranking.VeraTitleMetadata.StreamState.PENDING,
    onActiveListState: ((LazyListState) -> Unit)? = null,
    /** Main quest #24 and D9, passed on to VeraFilmPage */
    failed: Boolean = false,
    failHeld: Boolean = false,
    onRetryDetails: () -> Unit = {},
    failSecond: DetailAnswer.Second = DetailAnswer.Second.Downloads,
    onFailSecond: () -> Unit = {},
    scoresAnswered: Boolean = true,
    reviews: @Composable () -> Unit,
) {
    val context = LocalContext.current
    val view = LocalView.current
    val scope = rememberCoroutineScope()
    val calm = VeraCalm.current()
    val viewerId = stremio.viewer.collectAsState().value?.id.orEmpty()
    val continueWatching by stremio.continueWatching.collectAsState()
    val remembered = remember(viewerId, title.id) { VeraPlayerPrefs(context, viewerId, title.id) }
    // Drop legacy "Started" filter if previously saved (only All episodes / Not watched / Downloaded)
    var filter by remember(remembered) {
        val raw = remembered.episodeFilter
        mutableStateOf(if (raw in setOf("Not watched", "Downloaded")) raw!! else "All episodes")
    }
    var reverse by remember(remembered) { mutableStateOf(remembered.episodeReverse) }
    LaunchedEffect(remembered, filter, reverse) {
        remembered.episodeFilter = filter.takeIf { it != "All episodes" }
        remembered.episodeReverse = reverse
    }

    // Show Starter (Seasons poster shelf) vs Inline Season Expanded (Episodes | Cast, Extras & More)
    var expanded by rememberSaveable(title.id) { mutableStateOf(openSeason) }
    var filterMenu by remember { mutableStateOf(false) }
    var seasonDropdown by remember { mutableStateOf(false) }
    var actionEpisode by remember(title.id) { mutableStateOf<Video?>(null) }

    val seasons = details?.seasons.orEmpty()
    // TVDB's names for episodes the addon left unnamed ("Episode 12"), and its pictures for any that don't load:
    // asked only then (VeraEpisodeFill.kt)
    val addonVideos = details?.videos.orEmpty()
    var tvdbEps by remember(title.id) { mutableStateOf<Map<String, VeraTvdbEpisode>?>(null) }
    var thumbFailed by remember(title.id) { mutableStateOf(false) }
    val wantTvdb = thumbFailed || addonVideos.any { veraEpisodeUnnamed(it) || it.thumbnail == null }
    LaunchedEffect(title.id, wantTvdb) {
        if (wantTvdb && tvdbEps == null) tvdbEps = try {
            veraTvdbEpisodes(stremio.veraTvdbEpisodes(title.id))
        } catch (ce: kotlinx.coroutines.CancellationException) {
            throw ce
        } catch (_: Exception) {
            emptyMap()
        }
    }
    val allVideos = remember(addonVideos, tvdbEps) { addonVideos.map { veraEpisodeFilled(it, tvdbEps) } }
    // (episodes without season numbers: no seasons to pick from, so the episodes show straight away as one list)
    val flat = seasons.isEmpty() && allVideos.isNotEmpty()
    val shown = season ?: next?.season ?: seasons.firstOrNull()
    val videos = remember(allVideos, shown) { allVideos.filter { it.season == shown } }
    val downloadItems = VeraSaved.visibleDownloads(stremio)
    fun started(v: Video) = !v.watched && ((v.progress ?: 0f) > 0f || (v.id == details?.resumeVideoId && details.resumeMs > 0))
    val visible = remember(videos, filter, reverse, downloadItems, saved) {
        videos.filter { v ->
            when (filter) {
                "Not watched" -> !v.watched
                "Downloaded" -> saved(v.id)?.done == true
                else -> true
            }
        }.let { if (reverse) it.reversed() else it }
    }

    val visibleKeys = remember(visible) {
        veraUniqueKeys(visible) { if (it.id.isBlank()) "" else "ep:${it.id}" }
    }

    val resuming = next != null && details != null && next.id == details.resumeVideoId && details.resumeMs > 0
    val nextLeftText = if (resuming && details.durationMs > 0) {
        val mins = ((details.durationMs - details.resumeMs) / 60000).coerceAtLeast(1)
        if (mins >= 60) "${mins / 60}h ${mins % 60}m left" else "${mins}m left"
    } else null
    val nextProgress = if (resuming && details.durationMs > 0) {
        (details.resumeMs.toFloat() / details.durationMs).coerceIn(0f, 1f)
    } else 0f
    val knownLabel = remember(continueWatching, title.id) {
        val c = continueWatching.firstOrNull { it.title.id == title.id } ?: return@remember null
        val prefix = "${title.id}:"
        val rest = c.videoId?.takeIf { it.startsWith(prefix) }?.removePrefix(prefix) ?: return@remember null
        val parts = rest.split(":")
        if (parts.size != 2) return@remember null
        val s = parts[0].toIntOrNull() ?: return@remember null
        val e = parts[1].toIntOrNull() ?: return@remember null
        "${if (c.progress > 0f) "Resume" else "Play"} S$s E$e"
    }
    val playLabel = next?.let {
        val base = "${if (resuming) "Resume" else "Play"} S${it.season ?: 0} E${it.episode ?: 1}"
        if (nextLeftText != null) "$base · $nextLeftText" else base
    } ?: knownLabel
    val canDownloadNext = next != null && !next.upcoming
    val regularSeasonCount = seasons.count { it > 0 }
    val hasSpecials = 0 in seasons
    val seasonsHeading = when {
        regularSeasonCount > 0 && hasSpecials -> "$regularSeasonCount Season${if (regularSeasonCount == 1) "" else "s"} + Specials"
        regularSeasonCount > 0 -> "$regularSeasonCount Season${if (regularSeasonCount == 1) "" else "s"}"
        hasSpecials -> "Specials"
        else -> "Episodes"
    }

    VeraFilmPage(
        logos = logos,
        stremio = stremio,
        title = title,
        details = details,
        scores = scores,
        listState = listState,
        download = VeraFilmDownload(next?.let { saved(it.id) }, busy) {
            val n = next ?: return@VeraFilmDownload
            if (busy == null && !n.upcoming) {
                onDownload(listOf(n.id), "S${n.season ?: 1} E${n.episode ?: 1} · ${n.title}")
            }
        },
        reviewsOpen = reviewsOpen,
        onReviews = onReviews,
        onPlay = { next?.let { onPlay(it.id) } },
        onRestart = { next?.let { onRestart(it.id) } },
        onStreams = onStreams,
        onSearch = onSearch,
        onOpenSearchGrid = onOpenSearchGrid,
        metaExtra = null,
        playLabel = playLabel,
        resumingNow = resuming,
        resumeProgress = nextProgress,
        showDownload = canDownloadNext,
        wide = wide,
        paneStreams = paneStreams,
        onCloseStreams = onCloseStreams,
        streamsPane = streamsPane,
        playBusy = playBusy,
        streamState = streamState,
        onActiveListState = onActiveListState,
        failed = failed,
        failHeld = failHeld,
        onRetryDetails = onRetryDetails,
        failSecond = failSecond,
        onFailSecond = onFailSecond,
        scoresAnswered = scoresAnswered,
        onOpen = onOpen,
        seriesExpanded = expanded || flat,
        seasonsShelf = { seasonPosters ->
            if (seasons.isNotEmpty()) {
                item(key = "seasonsHeader", contentType = "seasonsHeader") {
                    val headerPad = com.notdxbi.dxbi.tv.phone.ui.shared.rememberVeraFacts().fillMaxWidth().padding(start = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gutter, end = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gutter, top = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.detailSectionTop, bottom = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.detailSectionBottom)
                    // Very large text (the action row's threshold): the hint goes under the heading, so
                    // "5 Seasons + Specials" is not squeezed into a column a word wide.
                    if (androidx.compose.ui.platform.LocalDensity.current.fontScale > DetailActions.SCROLL_FONT_SCALE) {
                        Column(headerPad) {
                            Text(seasonsHeading, color = Dx.Text, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                            Text("Tap a season for episodes", color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
                        }
                    } else Row(headerPad, verticalAlignment = Alignment.CenterVertically) {
                        Text(seasonsHeading, color = Dx.Text, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                        Text("Tap a season for episodes", color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
                    }
                }
                item(key = "seasonsRow", contentType = "seasonsRow") {
                    val cardW = veraPosterWidth()
                    LazyRow(
                        com.notdxbi.dxbi.tv.phone.ui.shared.rememberVeraFacts(),
                        contentPadding = PaddingValues(horizontal = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gutter),
                        horizontalArrangement = Arrangement.spacedBy(com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.posterGap),
                    ) {
                        items(seasons, key = { it }, contentType = { "season" }) { s ->
                            val epList = allVideos.filter { it.season == s }
                            val epCount = epList.size
                            val allWatched = epList.isNotEmpty() && epList.all { it.watched }
                            val posterUrl = seasonPosters[s] ?: title.art
                            Column(
                                Modifier
                                    .width(cardW)
                                    .veraPress(0.96f)
                                    .clickable {
                                        VeraHaptics.tick(view)
                                        onSeason(s)
                                        expanded = true
                                    },
                            ) {
                                Box(Modifier.fillMaxWidth().aspectRatio(2f / 3f).clip(RoundedCornerShape(VeraRadius.Poster))) {
                                    Art(posterUrl, seasonName(s), Modifier.fillMaxSize())
                                    if (allWatched) {
                                        Box(
                                            Modifier
                                                .align(Alignment.TopEnd)
                                                .padding(VeraSpace.sm)
                                                .size(20.dp)
                                                .clip(CircleShape)
                                                .background(Color.Black.copy(alpha = 0.72f)),
                                            contentAlignment = Alignment.Center,
                                        ) {
                                            Icon(VeraUiIcons.Check, contentDescription = "Watched", tint = Color.White, modifier = Modifier.size(13.dp))
                                        }
                                    }
                                }
                                Spacer(Modifier.height(VeraSpace.sm))
                                Text(seasonName(s), color = Dx.Text, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                if (epCount > 0) {
                                    Text("$epCount episode${if (epCount == 1) "" else "s"}", color = Dx.Muted, style = MaterialTheme.typography.bodySmall, maxLines = 1)
                                }
                            }
                        }
                    }
                }
            }
        },
        episodes = { tabMod ->
            item(key = "seasonControls", contentType = "seasonControls") {
                Row(
                    tabMod.fillMaxWidth().padding(start = Gutter, end = VeraSpace.sm, top = VeraSpace.md, bottom = VeraSpace.sm),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box {
                        Row(
                            Modifier
                                .veraPress(0.96f, enabled = !flat)
                                .clip(RoundedCornerShape(VeraRadius.Poster))
                                .background(VeraTokens.Surface2)
                                .border(1.dp, VeraTokens.Divider, RoundedCornerShape(VeraRadius.Poster))
                                .then(if (flat) Modifier else Modifier.clickable { seasonDropdown = true })
                                .padding(horizontal = VeraSpace.md, vertical = VeraSpace.sm),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(seasonName(shown), color = Dx.Text, style = MaterialTheme.typography.labelMedium)
                            if (!flat) {
                                Spacer(Modifier.width(VeraSpace.xs))
                                Icon(VeraUiIcons.ChevronDown, contentDescription = "Switch season", tint = Dx.Text, modifier = Modifier.size(18.dp))
                            }
                        }
                        DropdownMenu(expanded = seasonDropdown, onDismissRequest = { seasonDropdown = false }) {
                            VeraChoiceItem("All Seasons", false) { seasonDropdown = false; expanded = false }
                            HorizontalDivider()
                            seasons.forEach { s ->
                                VeraChoiceItem(seasonName(s), s == shown) { seasonDropdown = false; onSeason(s) }
                            }
                        }
                    }
                    Spacer(Modifier.weight(1f))
                    Box {
                        IconButton(modifier = Modifier.veraPress(0.92f), onClick = { filterMenu = true }) {
                            Icon(
                                VeraUiIcons.Filter,
                                contentDescription = "Filter and sort episodes",
                                tint = if (filter != "All episodes" || reverse) Dx.Accent else Dx.Text,
                            )
                        }
                        DropdownMenu(expanded = filterMenu, onDismissRequest = { filterMenu = false }) {
                            Text("SHOW", color = Dx.Muted, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = VeraSpace.md, vertical = VeraSpace.sm))
                            listOf("All episodes", "Not watched", "Downloaded").forEach { label ->
                                VeraChoiceItem(label, filter == label) { filter = label; filterMenu = false }
                            }
                            HorizontalDivider()
                            Text("ORDER", color = Dx.Muted, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = VeraSpace.md, vertical = VeraSpace.sm))
                            listOf("First to last", "Last to first").forEachIndexed { i, label ->
                                VeraChoiceItem(label, reverse == (i == 1)) { reverse = i == 1; filterMenu = false }
                            }
                        }
                    }
                    SeasonBar(emptyList(), shown, allVideos, saved, busy, onPick = {}, iconOnly = true) { ids ->
                        onDownload(ids, "${seasonName(shown)} · ${ids.size} episode${if (ids.size == 1) "" else "s"}")
                    }
                }
            }
            if (visible.isEmpty() && details?.state == Load.Ready) {
                item(key = "epEmpty", contentType = "epEmpty") {
                    Text("No episodes match this filter.", color = Dx.Muted, modifier = tabMod.padding(Gutter))
                }
            }
            itemsIndexed(visible, key = { i, _ -> visibleKeys[i] }, contentType = { _, _ -> "episode" }) { _, v ->
                VeraSeriesEpisode(
                    v = v,
                    started = started(v),
                    details = details,
                    runtime = title.runtime,
                    item = saved(v.id),
                    calm = calm,
                    modifier = tabMod,
                    onPlay = { onPlay(v.id) },
                    onMenu = { VeraHaptics.tick(view); actionEpisode = v },
                    fallbackThumb = veraTvdbMatch(v, tvdbEps)?.image,
                    onThumbFailed = { thumbFailed = true },
                )
            }
        },
        reviews = reviews,
    )

    // Episode Actions sheet: Quick-Play safe place for Choose stream, download controls, and watch status
    actionEpisode?.let { ep ->
        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        val item = saved(ep.id)
        val epTitle = buildString {
            ep.episode?.let { append("E").append(it).append(" · ") }
            append(ep.title.ifBlank { "Episode" })
        }
        val epMeta = listOfNotNull(
            ep.season?.let(::seasonName),
            ep.released?.let(::airDate),
            if (ep.upcoming) "Coming soon" else if (ep.watched) "Watched" else null,
        ).joinToString(" · ")
        val bottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
        ModalBottomSheet(
            onDismissRequest = { actionEpisode = null },
            sheetState = sheetState,
            containerColor = Dx.Surface,
            dragHandle = { VeraSheetHandle() },
        ) {
            Column(Modifier.fillMaxWidth().padding(bottom = VeraSpace.xl + bottom)) {
                Column(Modifier.fillMaxWidth().padding(start = VeraSpace.xl, end = VeraSpace.xl, top = VeraSpace.hair, bottom = VeraSpace.md)) {
                    Text(epTitle, color = Dx.Text, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (epMeta.isNotBlank()) {
                        Spacer(Modifier.height(VeraSpace.hair))
                        Text(epMeta, color = Dx.Muted, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
                HorizontalDivider(color = VeraTokens.Hairline)
                Column(Modifier.fillMaxWidth().padding(horizontal = VeraSpace.xl)) {
                    var hasAbove = false
                    if (!ep.upcoming) {
                        hasAbove = true
                        EpisodeSheetAction(
                            VeraUiIcons.Streams,
                            "Choose stream",
                        ) {
                            val epId = ep.id
                            scope.launch {
                                try {
                                    sheetState.hide()
                                } finally {
                                    actionEpisode = null
                                }
                                delay(80)
                                onEpisodeStreams(epId)
                            }
                        }
                        when {
                            item == null -> EpisodeSheetAction(
                                VeraUiIcons.Download,
                                "Download this episode",
                                trailing = if (busy != null) "Waiting…" else null,
                                enabled = busy == null,
                                showTopDivider = true,
                            ) {
                                actionEpisode = null
                                onDownload(listOf(ep.id), "S${ep.season ?: shown ?: 1} E${ep.episode ?: 1} · ${ep.title}")
                            }
                            item.done -> {
                                EpisodeSheetAction(VeraUiIcons.Play, "Play downloaded", accentTint = true, showTopDivider = true) {
                                    actionEpisode = null
                                    VeraSaved.play(context, item)
                                }
                                EpisodeSheetAction(VeraUiIcons.Trash, "Delete download", destructive = true, showTopDivider = true) {
                                    actionEpisode = null
                                    Downloads.remove(context, item)
                                }
                            }
                            item.failed -> {
                                EpisodeSheetAction(VeraUiIcons.Refresh, "Retry download", showTopDivider = true) {
                                    actionEpisode = null
                                    Downloads.retry(context, item)
                                }
                                EpisodeSheetAction(VeraUiIcons.Close, "Cancel download", destructive = true, showTopDivider = true) {
                                    actionEpisode = null
                                    Downloads.remove(context, item)
                                }
                            }
                            else -> {
                                val pct = item.percent.toInt()
                                EpisodeSheetAction(
                                    if (item.paused) VeraUiIcons.Play else VeraUiIcons.Pause,
                                    if (item.paused) "Resume download" else "Pause download",
                                    trailing = "$pct%",
                                    showTopDivider = true,
                                ) {
                                    actionEpisode = null
                                    if (item.paused) Downloads.resume(context, item) else Downloads.pause(context, item)
                                }
                                EpisodeSheetAction(VeraUiIcons.Close, "Cancel download", destructive = true, showTopDivider = true) {
                                    actionEpisode = null
                                    Downloads.remove(context, item)
                                }
                            }
                        }
                    }
                    // (the core marks it in the title it has open, which isn't this one until it's ready)
                    val canMark = details?.state == Load.Ready && details.coreReady
                    EpisodeSheetAction(
                        if (ep.watched) VeraUiIcons.CheckCircle else VeraUiIcons.Check,
                        if (ep.watched) "Mark as unwatched" else "Mark as watched",
                        enabled = canMark,
                        showTopDivider = hasAbove,
                    ) {
                        actionEpisode = null
                        if (stremio.viewer.value?.id.orEmpty() == viewerId) stremio.setWatched(ep.id, !ep.watched, false)
                    }
                    if ((ep.episode ?: 0) > 1) {
                        EpisodeSheetAction(
                            VeraUiIcons.DoneAll,
                            "Mark up to E${ep.episode} as watched",
                            enabled = canMark,
                            showTopDivider = true,
                        ) {
                            actionEpisode = null
                            if (stremio.viewer.value?.id.orEmpty() == viewerId) stremio.setWatched(ep.id, true, true)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun EpisodeSheetAction(
    icon: ImageVector,
    label: String,
    trailing: String? = null,
    accentTint: Boolean = false,
    destructive: Boolean = false,
    enabled: Boolean = true,
    showTopDivider: Boolean = false,
    onClick: () -> Unit,
) {
    if (showTopDivider) HorizontalDivider(color = VeraTokens.Hairline)
    val iconTint = when {
        !enabled -> Dx.Faint
        destructive -> VeraTokens.Destructive
        accentTint -> Dx.Accent
        else -> Dx.Muted
    }
    val textColor = when {
        !enabled -> Dx.Faint
        destructive -> VeraTokens.Destructive
        else -> Dx.Text
    }
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 50.dp)
            .veraPress(0.982f, enabled = enabled).clickable(enabled = enabled, onClick = onClick)
            .padding(vertical = VeraSpace.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, tint = iconTint, modifier = Modifier.size(20.dp))
        Spacer(Modifier.width(VeraSpace.lg))
        Text(label, color = textColor, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
        trailing?.let {
            Spacer(Modifier.width(VeraSpace.sm))
            Text(it, color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
        }
    }
}

/**
 * Episode row:
 * - No per-episode runtime on the date line (average runtime lives at top of page)
 * - Tapping thumbnail OR episode body quick-plays immediately (no tap-to-expand synopsis)
 * - Trailing `⋮` smoothly morphs into a live circular download progress ring while downloading/paused/failed,
 *   plays a green completion checkmark burst on finish, then settles back to `⋮` while green `Downloaded` stays on the date line.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun VeraSeriesEpisode(
    v: Video,
    started: Boolean,
    details: Details?,
    runtime: String?,
    item: Downloads.Item?,
    calm: Boolean,
    modifier: Modifier = Modifier,
    onPlay: () -> Unit,
    onMenu: () -> Unit,
    fallbackThumb: String? = null,
    onThumbFailed: () -> Unit = {},
) {
    val context = LocalContext.current
    var dlMenu by remember { mutableStateOf(false) }
    // Track live download → done transition for brief green checkmark celebration before morphing back to ⋮
    var wasActiveDl by remember(v.id) { mutableStateOf(item != null && !item.done && !item.failed) }
    var showJustDone by remember(v.id) { mutableStateOf(false) }
    LaunchedEffect(item?.done, item?.failed) {
        val active = item != null && !item.done && !item.failed
        if (active) {
            wasActiveDl = true
            showJustDone = false
        } else if (item?.done == true && wasActiveDl) {
            wasActiveDl = false
            if (!calm) {
                showJustDone = true
                delay(1200)
                showJustDone = false
            }
        } else {
            wasActiveDl = false
        }
    }

    val rowAlpha = if (v.watched || v.upcoming) 0.56f else 1f
    val left = if (started && v.id == details?.resumeVideoId && details.durationMs > 0) {
        "${((details.durationMs - details.resumeMs) / 60000).coerceAtLeast(1)}m left"
    } else if (started) {
        EPISODE_RUNTIME_RE.find(runtime.orEmpty())?.value?.toIntOrNull()?.let { "${(it * (1f - (v.progress ?: 0f))).toInt().coerceAtLeast(1)}m left" }
    } else null

    val baseMeta = listOfNotNull(
        v.released?.let(::airDate),
        when {
            v.upcoming -> "Coming soon"
            v.watched -> "Watched"
            else -> left
        },
    ).joinToString(" · ")

    val dlStatus: Pair<String, Color>? = when {
        item == null -> null
        item.done -> "Downloaded" to VeraTokens.StatusOk
        // (error text: DestructiveSoft reads 4.5:1 on every ground, VeraContrastTest; main quest D4)
        item.failed -> "Download failed" to VeraTokens.DestructiveSoft
        else -> {
            val dlPct = item.percent.toInt()
            if (item.paused) "Paused · $dlPct%" to Dx.Muted
            else "Downloading $dlPct%" to Dx.Accent
        }
    }

    val trailingState = when {
        showJustDone -> "doneBurst"
        item != null && !item.done -> "ring"
        else -> "more"
    }

    Column(modifier.fillMaxWidth()) {
        Row(
            Modifier
                .fillMaxWidth()
                .combinedClickable(enabled = !v.upcoming, onLongClick = onMenu, onClick = onPlay)
                .padding(start = Gutter, end = VeraSpace.sm, top = VeraSpace.md, bottom = VeraSpace.md),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                Modifier
                    .width(136.dp)
                    .aspectRatio(16f / 9f)
                    .clip(RoundedCornerShape(VeraRadius.Small))
                    .alpha(rowAlpha),
            ) {
                Art(v.thumbnail, "Play ${v.title}", Modifier.fillMaxSize().clearAndSetSemantics {}, RoundedCornerShape(VeraRadius.Small), fallback = fallbackThumb, onFailed = onThumbFailed)
                v.episode?.let { ep ->
                    Text(
                        "E$ep",
                        color = Color.White,
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1,
                        modifier = Modifier
                            .align(Alignment.TopStart)
                            .padding(VeraSpace.xs)
                            .clip(RoundedCornerShape(VeraRadius.Micro + 1.dp))
                            .background(Color.Black.copy(alpha = 0.78f))
                            .border(1.dp, VeraTokens.Hairline, RoundedCornerShape(VeraRadius.Micro + 1.dp))
                            .padding(horizontal = VeraSpace.sm, vertical = VeraSpace.hair),
                    )
                }
                if (v.upcoming) {
                    Text(
                        "UPCOMING",
                        color = VeraTokens.OnLight,
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier
                            .align(Alignment.BottomStart)
                            .padding(VeraSpace.xs)
                            .clip(RoundedCornerShape(VeraRadius.Micro))
                            .background(VeraTokens.LightSurface)
                            .padding(horizontal = VeraSpace.xs, vertical = VeraSpace.hair),
                    )
                } else if (started) {
                    Box(Modifier.align(Alignment.Center).size(28.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.6f)), contentAlignment = Alignment.Center) {
                        Icon(VeraUiIcons.Play, null, tint = Color.White, modifier = Modifier.size(16.dp))
                    }
                    val progress = v.progress ?: if (v.id == details?.resumeVideoId && details.durationMs > 0) details.resumeMs.toFloat() / details.durationMs else 0f
                    ProgressLine(progress.coerceIn(0f, 1f), Modifier.align(Alignment.BottomStart).fillMaxWidth())
                }
            }
            Spacer(Modifier.width(VeraSpace.md))
            Column(Modifier.weight(1f).alpha(rowAlpha)) {
                Text(
                    v.title.ifBlank { v.episode?.let { "Episode $it" } ?: "Episode" },
                    color = Dx.Text,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (baseMeta.isNotEmpty() || dlStatus != null) {
                    Text(
                        buildAnnotatedString {
                            if (baseMeta.isNotEmpty()) append(baseMeta)
                            if (dlStatus != null) {
                                if (baseMeta.isNotEmpty()) append(" · ")
                                withStyle(SpanStyle(color = dlStatus.second, fontWeight = FontWeight.Bold)) {
                                    append(dlStatus.first)
                                }
                            }
                        },
                        color = Dx.Muted,
                        style = MaterialTheme.typography.bodySmall,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.padding(top = VeraSpace.hair),
                    )
                }
                v.overview?.takeIf { it.isNotBlank() }?.let { overview ->
                    Text(
                        overview,
                        color = VeraTokens.TextTertiary,
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = FontWeight.Normal,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.padding(top = VeraSpace.xs),
                    )
                }
            }
            // Morphing trailing slot: ⋮ ↔ live circular download progress ring → completion checkmark → ⋮
            Box {
                Box(
                    Modifier
                        .size(44.dp)
                        .veraPress(0.95f).clip(CircleShape)
                        .clickable {
                            if (trailingState == "ring" && item != null) dlMenu = true else onMenu()
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    AnimatedContent(
                        targetState = trailingState,
                        transitionSpec = {
                            if (calm) fadeIn(tween(0)) togetherWith fadeOut(tween(0))
                            else (fadeIn(tween(VeraMotion.Dur.Ui, easing = VeraMotion.Decelerate)) + scaleIn(VeraMotion.dropletSpring, initialScale = 0.78f)) togetherWith
                                (fadeOut(tween(VeraMotion.Dur.Exit)) + scaleOut(tween(VeraMotion.Dur.Exit), targetScale = 0.78f))
                        },
                        label = "epTrailingMorph",
                    ) { state ->
                        when (state) {
                            "doneBurst" -> Box(
                                Modifier.size(30.dp).clip(CircleShape).background(VeraTokens.StatusOk.copy(alpha = 0.18f)).border(1.5.dp, VeraTokens.StatusOk, CircleShape),
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(VeraUiIcons.Check, contentDescription = "Downloaded", tint = VeraTokens.StatusOk, modifier = Modifier.size(16.dp))
                            }
                            "ring" -> if (item != null) {
                                Box(Modifier.size(36.dp), contentAlignment = Alignment.Center) {
                                    if (item.failed) {
                                        Box(
                                            Modifier.size(32.dp).clip(CircleShape).border(1.5.dp, VeraTokens.BorderStrong, CircleShape),
                                            contentAlignment = Alignment.Center,
                                        ) {
                                            Icon(VeraUiIcons.Refresh, contentDescription = "Retry download", tint = VeraTokens.TextPrimary, modifier = Modifier.size(16.dp))
                                        }
                                    } else {
                                        CircularProgressIndicator(
                                            progress = { (item.percent / 100f).coerceIn(0.05f, 1f) },
                                            color = if (item.paused) Dx.Muted else Dx.Accent,
                                            trackColor = VeraTokens.FillStrong,
                                            strokeWidth = 2.5.dp,
                                            modifier = Modifier.size(34.dp),
                                        )
                                        if (item.paused) {
                                            Icon(VeraUiIcons.Pause, contentDescription = "Download paused", tint = Color.White, modifier = Modifier.size(13.dp))
                                        } else {
                                            Text("${item.percent.toInt()}", color = Color.White, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold)
                                        }
                                    }
                                }
                            }
                            else -> Icon(
                                VeraUiIcons.MoreVert,
                                contentDescription = "Episode actions for ${v.title}",
                                tint = Dx.Muted,
                                modifier = Modifier.size(20.dp),
                            )
                        }
                    }
                }
                if (item != null && !item.done) {
                    DropdownMenu(expanded = dlMenu, onDismissRequest = { dlMenu = false }) {
                        if (item.failed) {
                            DropdownMenuItem(text = { Text("Retry download") }, onClick = { dlMenu = false; Downloads.retry(context, item) })
                        } else {
                            DropdownMenuItem(
                                text = { Text(if (item.paused) "Resume download" else "Pause download") },
                                onClick = {
                                    dlMenu = false
                                    if (item.paused) Downloads.resume(context, item) else Downloads.pause(context, item)
                                },
                            )
                        }
                        DropdownMenuItem(text = { Text("Cancel download") }, onClick = { dlMenu = false; Downloads.remove(context, item) })
                        DropdownMenuItem(text = { Text("More episode options") }, onClick = { dlMenu = false; onMenu() })
                    }
                }
            }
        }
        Box(Modifier.fillMaxWidth().padding(horizontal = Gutter).height(1.dp).background(VeraTokens.Hairline))
    }
}
