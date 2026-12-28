package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import androidx.compose.ui.semantics.Role
import androidx.compose.foundation.selection.toggleable
import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.notdxbi.dxbi.tv.Downloads
import com.notdxbi.dxbi.tv.TorrentEngine
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiCompanion
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiMood
import kotlinx.coroutines.launch
import com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraDialog
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTabPager
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraButton
import com.notdxbi.dxbi.tv.phone.ui.shared.rememberVeraTabPager
import com.notdxbi.dxbi.tv.phone.ui.shared.veraItem
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

/** The Downloads screen's two tabs (Downloads, Settings), by index, for its sideways swipe */
private val DOWNLOAD_TABS = listOf("0", "1")

/** The quality choices, the same as on a computer: value, name, what it means */
val DOWNLOAD_QUALITIES = listOf(
    Triple("best", "Best quality", "The sharpest stream that's ready. Biggest files."),
    Triple("2160", "4K", "Up to 4K."),
    Triple("1080", "1080p", "Sharp on any screen. Usually 1–4 GB for a film."),
    Triple("720", "720p", "Smaller files, fine on a phone. Usually around 1 GB."),
    Triple("small", "Smallest file", "The smallest 720p or better: saves the most space."),
)

private fun Context.activity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.activity()
    else -> null
}

fun sizeText(bytes: Long): String = when {
    bytes <= 0 -> ""
    bytes >= 1_000_000_000 -> "%.1f GB".format(bytes / 1e9)
    else -> "%.0f MB".format(bytes / 1e6)
}

/**
 * Downloading from a title's page: asks which quality (unless Downloads → Settings says to always
 * use one), finds each stream through dx.bi and starts saving it. "Choose the source myself" hands
 * back to the page, which opens the stream list for [onChoose].
 */
class Downloader(private val stremio: Stremio, private val context: Context, private val launch: (suspend () -> Unit) -> Unit) {
    var asking by mutableStateOf<Ask?>(null)
    var busy by mutableStateOf<String?>(null)
    var onChoose: (String) -> Unit = {}
    var askNotifications: () -> Unit = {}

    data class Ask(val type: String, val metaId: String, val videoIds: List<String>, val title: String, val detail: String)

    fun request(type: String, metaId: String, videoIds: List<String>, title: String, detail: String) {
        val todo = videoIds.filter { v -> Downloads.find(metaId, v)?.let { it.failed } ?: true }
        if (todo.isEmpty()) { VeraNotice.say(context, "Already downloaded"); return }
        val ask = Ask(type, metaId, todo, title, detail)
        val saved = Downloads.settings.value.quality
        if (saved != "ask") start(ask, saved) else asking = ask
    }

    fun start(ask: Ask, quality: String) {
        asking = null
        if (quality == "choose") { onChoose(ask.videoIds.first()); return }
        askNotifications()
        // (the app's, not the screen's: the title's page may be gone before the last episode is found)
        val context = context.applicationContext
        launch {
            var added = 0
            val problems = mutableListOf<String>()
            ask.videoIds.forEachIndexed { i, v ->
                busy = if (ask.videoIds.size > 1) "Finding streams… ${i + 1} of ${ask.videoIds.size}" else "Finding the stream…"
                stremio.downloadStream(ask.type, ask.metaId, v, quality)
                    .onSuccess { if (Downloads.add(context, it.toString(), quiet = true)) added++ }
                    .onFailure { problems += it.message ?: "Couldn't download it." }
            }
            busy = null
            val message = when {
                added > 0 && problems.isEmpty() -> if (added == 1) "Downloading. See Profile → Downloads." else "Downloading $added episodes"
                added > 0 -> "Downloading $added of ${ask.videoIds.size}. ${problems.size} had no ready stream."
                else -> problems.firstOrNull() ?: "Couldn't download that."
            }
            VeraNotice.say(context, message)
        }
    }
}

/**
 * Where a Downloader finds its streams: app-wide, so leaving the title's page halfway through "Download
 * season" doesn't stop it queueing the rest (it was the page's scope, cancelled with it)
 */
private val downloadScope = kotlinx.coroutines.MainScope()

@Composable
fun rememberDownloader(stremio: Stremio): Downloader {
    val context = LocalContext.current
    // (Android 13 and later ask before an app shows notifications: downloads show their progress in one)
    val notifications = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {}
    val d = remember { Downloader(stremio, context) { block -> downloadScope.launch { block() } } }
    LaunchedEffect(Unit) { Downloads.manager(context) }
    d.askNotifications = {
        if (android.os.Build.VERSION.SDK_INT >= 33 &&
            androidx.core.content.ContextCompat.checkSelfPermission(context, android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED
        ) notifications.launch(android.Manifest.permission.POST_NOTIFICATIONS)
    }
    d.asking?.let { ask -> QualityDialog(ask, canChoose = ask.videoIds.size == 1, onDismiss = { d.asking = null }) { q -> d.start(ask, q) } }
    return d
}

@Composable
private fun QualityDialog(ask: Downloader.Ask, canChoose: Boolean, onDismiss: () -> Unit, onPick: (String) -> Unit) {
    val context = LocalContext.current
    var always by remember { mutableStateOf(false) }
    // (one button, Cancel: a pick is the answer; Cancel in Vera's plain text colour, as VeraDialog's own Cancel)
    VeraDialog(
        title = "Download ${ask.title}",
        onDismiss = onDismiss,
        confirmLabel = "Cancel",
        onConfirm = onDismiss,
        dismissLabel = null,
        confirmColor = Dx.Text,
    ) {
        LazyColumn(Modifier.heightIn(max = 460.dp), verticalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
            // (the episode or season under the title, as the first line of the dialog's body)
            if (ask.detail.isNotEmpty()) item { Text(ask.detail, color = Dx.Muted, style = MaterialTheme.typography.bodyMedium) }
            items(DOWNLOAD_QUALITIES) { (value, label, note) ->
                Column(Modifier.fillMaxWidth().veraPress(0.982f).clip(RoundedCornerShape(VeraRadius.Control)).background(Dx.Raised).clickable {
                    if (always) Downloads.setQuality(context, value)
                    onPick(value)
                }.padding(VeraSpace.md)) {
                    Text(label, color = Dx.Text, style = MaterialTheme.typography.titleSmall)
                    Text(note, color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
                }
            }
            if (canChoose) item {
                Column(Modifier.fillMaxWidth().veraPress(0.982f).clip(RoundedCornerShape(VeraRadius.Control)).border(1.dp, Dx.Line, RoundedCornerShape(VeraRadius.Control)).clickable { onPick("choose") }.padding(VeraSpace.md)) {
                    Text("Choose the source myself", color = Dx.Text, style = MaterialTheme.typography.titleSmall)
                    Text("Opens the streams: tap the one you want to download.", color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
                }
            }
            item {
                Row(Modifier.fillMaxWidth().clickable { always = !always }, verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(always, { always = it }, colors = CheckboxDefaults.colors(checkedColor = Dx.Accent, checkmarkColor = VeraTokens.OnAccent))
                    Text("Always use this quality", color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
                }
            }
        }
    }
}

/**
 * An episode's (or film's) download button: ⬇, a ring filling up, ✓ once it's saved. Tapping one
 * that's started gives its choices (play it, pause, delete).
 */
@Composable
fun DownloadIcon(item: Downloads.Item?, size: Dp = 34.dp, onDownload: () -> Unit) {
    val context = LocalContext.current
    val view = androidx.compose.ui.platform.LocalView.current
    var menu by remember { mutableStateOf(false) }
    Box(
        Modifier.size(maxOf(size, 48.dp)).clickable(
            interactionSource = remember { androidx.compose.foundation.interaction.MutableInteractionSource() },
            indication = null,
        ) {
            VeraHaptics.tick(view)
            if (item == null) onDownload() else menu = true
        },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier.size(size).veraPress(0.92f).clip(CircleShape)
                .background(if (item?.done == true) Dx.Accent else Color.Transparent)
                .then(if (item?.done == true) Modifier else Modifier.border(1.5.dp, if (item?.failed == true) VeraTokens.DestructiveSoft else Dx.Faint, CircleShape)),
            contentAlignment = Alignment.Center,
        ) {
            when {
                item == null -> Icon(VeraUiIcons.Download, contentDescription = "Download", tint = Dx.Text, modifier = Modifier.size(size * 0.55f))
                item.done -> Icon(VeraUiIcons.Check, contentDescription = "Downloaded", tint = VeraTokens.OnAccent, modifier = Modifier.size(size * 0.55f))
                item.failed -> Icon(VeraUiIcons.ErrorOutline, contentDescription = "Didn't download", tint = VeraTokens.DestructiveSoft, modifier = Modifier.size(size * 0.6f))
                item.paused -> Icon(VeraUiIcons.Pause, contentDescription = "Paused", tint = Dx.Text, modifier = Modifier.size(size * 0.5f))
                else -> {
                    CircularProgressIndicator(progress = { item.percent / 100f }, color = Dx.Accent, trackColor = Color.Transparent, strokeWidth = 2.5.dp, modifier = Modifier.size(size))
                    Text("${item.percent.toInt()}", color = Dx.Text, style = MaterialTheme.typography.labelSmall)
                }
            }
        }
        if (item != null) DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
            if (item.done) DropdownMenuItem(text = { Text("Play downloaded") }, onClick = { menu = false; VeraSaved.play(context, item) })
            if (item.failed) DropdownMenuItem(text = { Text("Try again") }, onClick = { menu = false; Downloads.retry(context, item) })
            if (!item.done && !item.failed) DropdownMenuItem(text = { Text(if (item.paused) "Resume" else "Pause") }, onClick = { menu = false; if (item.paused) Downloads.resume(context, item) else Downloads.pause(context, item) })
            DropdownMenuItem(text = { Text(if (item.done) "Delete download" else if (item.failed) "Remove" else "Cancel download") }, onClick = { menu = false; Downloads.remove(context, item) })
        }
    }
}

/** What a download is doing, in words */
fun downloadStatus(d: Downloads.Item, waiting: Boolean): String = when {
    d.done -> listOf(sizeText(d.total.takeIf { it > 0 } ?: d.bytes), if (d.watched) "Watched" else "").filter { it.isNotEmpty() }.joinToString(" · ")
    d.failed && d.stream.optString("url").startsWith("${TorrentEngine.SCHEME}:") -> "Didn't finish: nobody sharing this torrent could be reached for a while. Try again, or pick another stream."
    d.failed -> "Didn't finish: the link may have expired, or your debrid service isn't ready yet. Try again."
    d.paused -> "Paused · ${d.percent.toInt()}%"
    waiting -> if (Downloads.settings.value.wifiOnly) "Waiting for Wi-Fi · ${d.percent.toInt()}%" else "Waiting for a connection · ${d.percent.toInt()}%"
    else -> "Downloading ${d.percent.toInt()}%" + (if (d.total > 0) " of ${sizeText(d.total)}" else if (d.bytes > 0) " · ${sizeText(d.bytes)}" else "")
}

// ---------------------------------------------------------------------------------------------------
// Downloads: films and episodes saved to the phone, and their settings

@Composable
fun DownloadsScreen(
    onBack: (() -> Unit)?,
    offline: Boolean = false,
    onBrowseFilms: (() -> Unit)? = null,
    stremio: Stremio? = VeraSaved.stremio,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    LaunchedEffect(Unit) { Downloads.manager(context) }
    val activeViewer = stremio?.viewer?.collectAsState()?.value
    // Defensive lock guard: even a direct route push cannot expose downloaded titles while locked on a kids profile
    var lockState by remember(activeViewer?.id, offline, stremio) {
        mutableStateOf<Boolean?>(
            when {
                offline -> false
                stremio == null -> VeraSaved.offlineDownloadsBlocked(context)
                activeViewer?.kids == true -> true
                else -> null
            },
        )
    }
    var gatePinWrong by remember(activeViewer?.id) { mutableStateOf<String?>(null) }
    LaunchedEffect(stremio, activeViewer?.id, offline) {
        if (offline) {
            lockState = false
            return@LaunchedEffect
        }
        val s = stremio ?: return@LaunchedEffect
        when (s.veraLocked()) {
            false -> lockState = false
            true -> lockState = s.veraUnlock(null)?.optBoolean("ok") != true
            null -> {
                lockState = true
                VeraNotice.say(context, "Vera isn't ready yet. Try again in a moment.")
                onBack?.invoke()
            }
        }
    }
    val items = VeraSaved.visibleDownloads(if (offline) null else stremio)
    val waiting by Downloads.waiting.collectAsState()
    var tab by remember { mutableStateOf(0) }
    var removing by remember { mutableStateOf<Downloads.Item?>(null) }
    // (the screen's dialogs, here so the sideways swipe below can stay off while one is open)
    var veraAsk by remember { mutableStateOf(false) }
    var moving by remember { mutableStateOf<Downloads.Place?>(null) }
    // (Delete watched's dialog goes with the list: the last download gone, it's closed, so the swipe isn't left off)
    LaunchedEffect(items.isEmpty()) { if (items.isEmpty()) veraAsk = false }
    Column(Modifier.fillMaxSize().then(com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.ground()).windowInsetsPadding(WindowInsets.safeDrawing)) {
        ScreenTitle("Downloads", onBack)
        // Vera: offline (before the page is up) nothing can say which titles a kids profile may see, nor check
        // the parental/profile PIN: when this phone was last on a kids or PIN-locked profile, downloads stay closed
        if (offline && VeraSaved.offlineDownloadsBlocked(context)) {
            val reason = if (VeraSaved.lastKids(context)) {
                "This phone was last used on a kids profile. Downloads open once Vera has connected and a grown-up's profile is chosen."
            } else {
                "This phone was last used on a PIN-locked profile. Downloads open once Vera has connected and your profile is unlocked."
            }
            Text(
                reason,
                color = Dx.Muted, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(Gutter),
            )
            return@Column
        }
        if (!offline && lockState != false) {
            if (lockState == null) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Dx.Accent) }
            } else {
                val s = stremio
                if (s != null) {
                    com.notdxbi.dxbi.tv.phone.ui.settings.PinDialog(
                        "Downloads need the parental PIN.",
                        error = gatePinWrong,
                        onCancel = { gatePinWrong = null; onBack?.invoke() },
                    ) { pin ->
                        gatePinWrong = null
                        scope.launch {
                            val r = s.veraUnlock(pin)
                            if (r?.optBoolean("ok") == true) lockState = false
                            else gatePinWrong = com.notdxbi.dxbi.tv.phone.ui.settings.veraPinLockoutMessage(r)
                                ?: "That isn't the parental PIN."
                        }
                    }
                }
            }
            return@Column
        }
        val storageMissing by Downloads.storageMissing.collectAsState()
        if (storageMissing) Text(
            "Your memory card isn't in this phone. Downloads saved on it can't play, and new ones wait, until it's back. To save to the phone instead, choose Phone storage in Settings.",
            color = VeraTokens.DestructiveSoft, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(horizontal = Gutter, vertical = VeraSpace.xs),
        )
        if (offline) Text("You're offline. Your downloads still play.", color = Dx.Muted, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(horizontal = Gutter, vertical = VeraSpace.xs))
        val tabPager = rememberVeraTabPager(DOWNLOAD_TABS, tab.toString()) { tab = it.toInt() }
        // (main quest #9: Library's and Search's underline tabs, not pills)
        com.notdxbi.dxbi.tv.phone.ui.search.VeraTypeTabs(
            listOf("0" to (if (items.isEmpty()) "Downloads" else "Downloads (${items.size})"), "1" to "Settings"),
            tab.toString(), { tab = it.toInt() }, Modifier.padding(horizontal = VeraSpace.tabsInset),
            pagerProgress = tabPager.progress,
        )
        Spacer(Modifier.height(VeraSpace.md))
        // (a sideways swipe below the tabs goes to the other one, as on Addons; off while a dialog is open)
        VeraTabPager(tabPager, Modifier.fillMaxWidth().weight(1f), enabled = removing == null && !veraAsk && moving == null) { key, _ ->
            Column(Modifier.fillMaxSize()) {
                if (key == "1") { DownloadSettings(moving) { moving = it }; return@Column }
                if (items.isEmpty()) {
                    Column(
                        Modifier.fillMaxSize()
                            .verticalScroll(rememberScrollState())
                            .padding(horizontal = VeraSpace.xxxl, vertical = VeraSpace.xxl),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center,
                    ) {
                        LumiCompanion(LumiMood.Empty, size = 88.dp)
                        Spacer(Modifier.height(VeraSpace.lg))
                        Text(
                            "Nothing downloaded yet.",
                            style = MaterialTheme.typography.headlineMedium.copy(color = VeraTokens.Ivory),
                            textAlign = TextAlign.Center,
                        )
                        // (main quest #9: names the buttons as the title pages show them; the ⋮ is drawn in the
                        // line, and TalkBack reads it as "the three-dot menu")
                        val noteStyle = MaterialTheme.typography.bodyLarge.copy(lineHeight = VeraSize.emptyTextLine, textAlign = TextAlign.Center)
                        val glyph = with(androidx.compose.ui.platform.LocalDensity.current) { VeraSize.inlineGlyph.toSp() }
                        val note = androidx.compose.ui.text.buildAnnotatedString {
                            append("On a film, tap Download under Play. On a series, tap ")
                            appendInlineContent("kebab", "the three-dot menu")
                            append(" next to an episode, then Download this episode, or tap Download season.")
                        }
                        val kebab = mapOf(
                            "kebab" to androidx.compose.foundation.text.InlineTextContent(
                                androidx.compose.ui.text.Placeholder(glyph, glyph, androidx.compose.ui.text.PlaceholderVerticalAlign.TextCenter),
                            ) {
                                Box(Modifier.fillMaxSize().clip(CircleShape).background(VeraTokens.ButtonRaised), contentAlignment = Alignment.Center) {
                                    Icon(VeraUiIcons.MoreVert, contentDescription = null, tint = VeraTokens.TextSecondary, modifier = Modifier.fillMaxSize().padding(VeraSpace.hair))
                                }
                            },
                        )
                        Spacer(Modifier.height(VeraSpace.sm))
                        Text(note, color = Dx.Muted, style = noteStyle, inlineContent = kebab, modifier = Modifier.widthIn(max = VeraSize.emptyText))
                        Spacer(Modifier.height(VeraSpace.sm))
                        Text("Choose the quality in Settings, above.", color = Dx.Muted, style = noteStyle, modifier = Modifier.widthIn(max = VeraSize.emptyText))
                        if (onBrowseFilms != null) {
                            Spacer(Modifier.height(VeraSpace.xxl))
                            VeraButton("Browse films", VeraUiIcons.Movie, primary = true, sidePad = VeraSpace.xl, onClick = onBrowseFilms)
                        }
                    }
                    return@Column
                }
                val watched = items.count { it.watched && it.done }
                val used = items.sumOf { if (it.done) maxOf(it.total, it.bytes) else it.bytes }
                Row(Modifier.fillMaxWidth().padding(horizontal = Gutter), verticalAlignment = Alignment.CenterVertically) {
                    Text("${sizeText(used).ifEmpty { "Nothing" }} on this phone", color = Dx.Muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                    if (watched > 0) TextButton(modifier = Modifier.veraPress(0.95f), onClick = { veraAsk = true }) { Text("Delete watched ($watched)", color = Dx.Muted) }
                    if (veraAsk) VeraDialog(
                        title = "Delete $watched watched ${if (watched == 1) "download" else "downloads"}?",
                        onDismiss = { veraAsk = false },
                        confirmLabel = "Delete",
                        onConfirm = { veraAsk = false; Downloads.removeWatched(context, items) },
                    ) { Text("They can be downloaded again later.") }
                }
                val groups = items.groupBy { it.metaId.ifEmpty { it.title } }
                LazyColumn(contentPadding = PaddingValues(bottom = VeraSpace.xxxl)) {
                    groups.forEach { (key, list) ->
                        item(key = "h:$key") {
                            val first = list.first()
                            Row(Modifier.padding(start = Gutter, end = Gutter, top = VeraSpace.lg, bottom = VeraSpace.sm), verticalAlignment = Alignment.CenterVertically) {
                                if (first.poster != null) { Art(first.poster, first.title, Modifier.width(30.dp).height(45.dp), RoundedCornerShape(VeraRadius.Micro)); Spacer(Modifier.width(VeraSpace.md)) }
                                Column {
                                    Text(first.title, color = Dx.Text, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    Text(if (first.type == "series" || list.size > 1 || first.season != null) "${list.size} episode${if (list.size == 1) "" else "s"}" else "Film", color = Dx.Faint, style = MaterialTheme.typography.bodySmall)
                                }
                            }
                        }
                        items(list, key = { it.id }) { d ->
                            Row(
                                veraItem().fillMaxWidth().clickable(enabled = d.done) { VeraSaved.play(context, d) }.padding(horizontal = Gutter, vertical = VeraSpace.sm),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Box(Modifier.width(124.dp).height(70.dp)) {
                                    Art(d.art, d.title, Modifier.fillMaxSize(), RoundedCornerShape(VeraRadius.Small))
                                    if (d.done) Box(Modifier.align(Alignment.Center).size(30.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.5f)).border(1.dp, Color.White, CircleShape), contentAlignment = Alignment.Center) {
                                        Icon(VeraUiIcons.Play, contentDescription = "Play", tint = Color.White, modifier = Modifier.size(20.dp))
                                    } else LinearProgressIndicator(progress = { d.percent / 100f }, color = Dx.Accent, trackColor = VeraTokens.FillStrong, modifier = Modifier.align(Alignment.BottomStart).fillMaxWidth().height(3.dp))
                                }
                                Spacer(Modifier.width(VeraSpace.md))
                                Column(Modifier.weight(1f)) {
                                    Text(d.subtitle.ifEmpty { d.title }, color = Dx.Text, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                                    val what = listOf(d.quality, d.provider).filter { it.isNotEmpty() }.joinToString(" · ")
                                    if (what.isNotEmpty()) Text(what, color = Dx.Faint, style = MaterialTheme.typography.bodySmall, maxLines = 1)
                                    Text(downloadStatus(d, waiting), color = if (d.failed) VeraTokens.DestructiveSoft else Dx.Muted, style = MaterialTheme.typography.bodySmall)
                                }
                                DownloadRowMenu(d, onDelete = { removing = d })
                            }
                        }
                    }
                }
            }
        }
    }
    LaunchedEffect(items) { if (items.none { it.id == removing?.id }) removing = null }
    removing?.takeIf { d -> items.any { it.id == d.id } }?.let { d ->
        VeraDialog(
            title = if (d.done) "Delete this download?" else "Stop this download?",
            onDismiss = { removing = null },
            confirmLabel = "Delete",
            onConfirm = { Downloads.remove(context, d); removing = null },
        ) { Text(listOf(d.title, d.subtitle).filter { it.isNotEmpty() }.joinToString(" · ")) }
    }
}

@Composable
private fun DownloadRowMenu(d: Downloads.Item, onDelete: () -> Unit) {
    val context = LocalContext.current
    var open by remember { mutableStateOf(false) }
    Box {
        TextButton(onClick = { open = true }, modifier = Modifier.veraPress(0.95f).semantics { contentDescription = "More for ${d.title}" }) { Text("•••", color = Dx.Muted, modifier = Modifier.clearAndSetSemantics {}) }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            if (d.done) DropdownMenuItem(text = { Text("Play") }, onClick = { open = false; VeraSaved.play(context, d) })
            if (d.done) DropdownMenuItem(text = { Text(if (d.watched) "Mark as not watched" else "Mark as watched") }, onClick = { open = false; Downloads.setWatched(context, d, !d.watched) })
            if (d.failed) DropdownMenuItem(text = { Text("Try again") }, onClick = { open = false; Downloads.retry(context, d) })
            if (!d.done && !d.failed) DropdownMenuItem(text = { Text(if (d.paused) "Resume" else "Pause") }, onClick = { open = false; if (d.paused) Downloads.resume(context, d) else Downloads.pause(context, d) })
            DropdownMenuItem(text = { Text("Delete", color = com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens.Destructive) }, onClick = { open = false; onDelete() })
        }
    }
}

@Composable
private fun DownloadSettings(moving: Downloads.Place?, onMoving: (Downloads.Place?) -> Unit) {
    val context = LocalContext.current
    val s by Downloads.settings.collectAsState()
    val places = remember { Downloads.places(context) }
    var progress by remember { mutableStateOf<Float?>(null) }
    LazyColumn(contentPadding = PaddingValues(bottom = VeraSpace.xxxl)) {
        item {
            SettingPick(
                "Quality", "What the Download buttons save. Ask each time lets you choose for every download, including picking the exact stream yourself.",
                listOf("ask" to "Ask each time") + DOWNLOAD_QUALITIES.map { it.first to it.second }, s.quality,
            ) { Downloads.setQuality(context, it) }
        }
        item {
            SettingPick(
                "Delete watched downloads", "A download counts as watched once you play it to the end. You can always delete any download yourself.",
                listOf("off" to "Never", "finished" to "As soon as I finish one", "day" to "A day after I finish one"), s.autoDelete,
            ) { Downloads.setAutoDelete(context, it) }
        }
        item {
            Row(Modifier.fillMaxWidth().toggleable(s.wifiOnly, role = Role.Switch) { Downloads.setWifiOnly(context, it) }.padding(horizontal = Gutter, vertical = VeraSpace.md), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("Download on Wi-Fi only", color = Dx.Text, style = MaterialTheme.typography.titleSmall)
                    Text("Saves your mobile data: downloads wait for Wi-Fi.", color = Dx.Faint, style = MaterialTheme.typography.bodySmall)
                }
                // (one node with its label for TalkBack: the row toggles, UX audit #2)
                Switch(s.wifiOnly, null, colors = SwitchDefaults.colors(checkedTrackColor = Dx.Accent, checkedThumbColor = com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.knob(), uncheckedTrackColor = Dx.Raised))
            }
        }
        item {
            Column(Modifier.padding(horizontal = Gutter, vertical = VeraSpace.md)) {
                Text("Where downloads go", color = Dx.Text, style = MaterialTheme.typography.titleSmall)
                Text(if (places.size > 1) "The phone, or a memory card. Moving them takes a moment and restarts Vera." else "On this phone (no memory card found).", color = Dx.Faint, style = MaterialTheme.typography.bodySmall)
                Spacer(Modifier.height(VeraSpace.sm))
                places.forEach { p ->
                    val on = p.index == s.storage
                    Row(
                        Modifier.fillMaxWidth().padding(vertical = VeraSpace.xs).clip(RoundedCornerShape(VeraRadius.Control)).background(if (on) Dx.Raised else Dx.Surface)
                            .then(if (on) Modifier.border(1.dp, Dx.Accent, RoundedCornerShape(VeraRadius.Control)) else Modifier)
                            .veraPress(0.95f, enabled = !on).clickable(enabled = !on) { onMoving(p) }.padding(VeraSpace.md),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(p.label, color = Dx.Text, style = MaterialTheme.typography.titleSmall)
                            if (p.free >= 0) Text("${sizeText(p.free)} free", color = Dx.Faint, style = MaterialTheme.typography.bodySmall)
                        }
                        if (on) Icon(VeraUiIcons.Check, contentDescription = "Chosen", tint = Dx.Accent)
                    }
                }
            }
        }
    }
    moving?.let { p ->
        val count = Downloads.items.value.size
        // Whether other downloads are there already (null while it looks): those aren't touched, only switched to
        var occupied by remember(p) { mutableStateOf<Boolean?>(null) }
        LaunchedEffect(p) {
            occupied = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { Downloads.holdsOthers(context, p) }
        }
        // (the copy runs only while Vera is in front: the screen stays on for it)
        val view = androidx.compose.ui.platform.LocalView.current
        val copying = progress != null
        androidx.compose.runtime.DisposableEffect(view, copying) {
            view.keepScreenOn = copying
            onDispose { view.keepScreenOn = false }
        }
        // (while moving: no Cancel, and the dialog can't be closed; the failure notice comes once it has closed)
        VeraDialog(
            title = if (occupied == true) "Use the downloads already there?" else "Save downloads to ${p.label.lowercase()}?",
            onDismiss = { if (progress == null) onMoving(null) },
            confirmLabel = if (progress != null) "Moving…" else if (occupied == true) "Switch" else "Move",
            onConfirm = {
                val activity = context.activity()
                if (activity != null && occupied == true) {
                    if (!Downloads.switchTo(activity, p)) {
                        onMoving(null)
                        VeraNotice.say(context, "Couldn't switch. Your downloads are still where they were.")
                    }
                } else if (activity != null) {
                    progress = 0f
                    Downloads.moveTo(activity, p, { f -> progress = f }) { msg ->
                        progress = null
                        onMoving(null)
                        VeraNotice.say(context, msg)
                    }
                }
            },
            dismissLabel = if (progress == null) "Cancel" else null,
            confirmEnabled = progress == null && occupied != null,
        ) {
            Column {
                if (occupied == true) Text("There are other downloads on the ${p.label.lowercase()} already, so nothing is moved. Vera restarts and uses those. The ones you have now stay where they are, but can't play offline until you switch back.", color = Dx.Muted)
                else Text(if (count > 0) "Your $count download${if (count == 1) "" else "s"} move there too, then Vera restarts." else "New downloads go there. Vera restarts to switch.", color = Dx.Muted)
                progress?.let { Spacer(Modifier.height(VeraSpace.md)); LinearProgressIndicator(progress = { it }, color = Dx.Accent, modifier = Modifier.fillMaxWidth()) }
            }
        }
    }
}

@Composable
private fun SettingPick(title: String, note: String, options: List<Pair<String, String>>, value: String, onPick: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().veraPress(0.982f).clickable { open = true }.padding(horizontal = Gutter, vertical = VeraSpace.md), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(title, color = Dx.Text, style = MaterialTheme.typography.titleSmall)
            Text(note, color = Dx.Faint, style = MaterialTheme.typography.bodySmall)
        }
        Spacer(Modifier.width(VeraSpace.md))
        Box {
            Text(options.firstOrNull { it.first == value }?.second ?: value, color = Dx.Muted, style = MaterialTheme.typography.bodyMedium)
            DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                options.forEach { (v, label) -> DropdownMenuItem(text = { Text(label) }, onClick = { open = false; onPick(v) }) }
            }
        }
    }
}
