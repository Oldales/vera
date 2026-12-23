package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import androidx.compose.foundation.layout.heightIn
import androidx.compose.ui.semantics.heading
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import com.notdxbi.dxbi.tv.phone.Addon
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.objects
import kotlinx.coroutines.launch
import com.notdxbi.dxbi.tv.phone.ui.library.VeraLibrary
import com.notdxbi.dxbi.tv.phone.ui.search.VeraTypeTabs
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraDialog
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTabPager
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.rememberVeraTabPager
import com.notdxbi.dxbi.tv.phone.ui.shared.veraItem
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

/** A screen's title bar, with Back when it isn't a tab */
@Composable
fun ScreenTitle(title: String, onBack: (() -> Unit)? = null, actions: @Composable () -> Unit = {}) {
    // (taller with a large font rather than cutting the title; the title a heading for TalkBack, UX audit #11, #14)
    Row(Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(start = if (onBack == null) Gutter else 0.dp, end = VeraSpace.sm), verticalAlignment = Alignment.CenterVertically) {
        if (onBack != null) IconButton(modifier = Modifier.veraPress(0.92f), onClick = onBack) { Icon(VeraUiIcons.ArrowBack, contentDescription = "Back", tint = Dx.Text) }
        // (after Back, 8 dp on: 56 dp in, where the title page's collapsed header and Search's folded title start)
        Text(title, style = if (onBack == null) MaterialTheme.typography.headlineMedium else MaterialTheme.typography.titleLarge, color = Dx.Text, modifier = Modifier.weight(1f).padding(start = if (onBack != null) VeraSpace.sm else 0.dp).semantics { heading() })
        actions()
    }
}

/** A row of pills where one is chosen */
@Composable
fun Choices(options: List<String>, selected: Int, progress: Float? = null, onSelect: (Int) -> Unit) {
    val view = androidx.compose.ui.platform.LocalView.current
    // (with pages under it (VeraTabPager's progress), the light pill moves with them as Search's underline does:
    // each pill is as light as the pages are near its own)
    LazyRow(contentPadding = PaddingValues(horizontal = Gutter), horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
        itemsIndexed(options) { i, label ->
            // (the pill and its text change colour together on VeraMotion's liquid spring; at once under reduced motion)
            val spec = if (VeraCalm.current()) androidx.compose.animation.core.snap<Color>() else VeraMotion.liquidColorSpec
            val fill by androidx.compose.animation.animateColorAsState(if (i == selected) VeraTokens.ChipSelectedBg else Dx.Raised, spec, label = "choiceFill")
            val fillNow = if (progress == null) fill
            else androidx.compose.ui.graphics.lerp(Dx.Raised, VeraTokens.ChipSelectedBg, (1f - kotlin.math.abs(progress - i)).coerceIn(0f, 1f))
            // (the text follows the pill: dark ink on the light half of the blend, light ink on the dark half.
            // Blending the text too left grey on grey mid-swipe; 0.18 is where both read equally well)
            val inkNow = if (fillNow.luminance() > 0.18f) VeraTokens.OnLight else Dx.Text
            Box(
                Modifier.height(34.dp).veraPress(0.95f).clip(CircleShape).drawBehind { drawRect(fillNow) }
                    .semantics { this.selected = i == selected }.clickable {
                        if (i != selected) VeraHaptics.segment(view)
                        onSelect(i)
                    }.padding(horizontal = VeraSpace.lg),
                contentAlignment = Alignment.Center,
            ) { Text(label, color = inkNow, style = MaterialTheme.typography.labelMedium) }
        }
    }
}

// ---------------------------------------------------------------------------------------------------
// Addons: installed, Official and Community, and adding one from a link

private val ADDON_TYPES = listOf("0" to "All", "1" to "Films", "2" to "Series")

@Composable
fun AddonsScreen(stremio: Stremio, onBack: (() -> Unit)? = null) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var list by rememberSaveable { mutableStateOf(0) }
    var type by rememberSaveable { mutableStateOf(0) }
    var adding by remember { mutableStateOf(false) }
    var removing by remember { mutableStateOf<Addon?>(null) }
    var busy by remember { mutableStateOf<String?>(null) }
    val installed by stremio.installedAddons.collectAsState()
    val activeViewer by stremio.viewer.collectAsState()
    // Defensive screen-level lock guard + per-action PIN gate: on a kids profile, Addons stays closed until
    // the parental PIN is given; cancelling the PIN dialog while locked pops back immediately.
    var lockState by remember(activeViewer?.id) { mutableStateOf<Boolean?>(if (activeViewer?.kids == true) true else null) }
    var gatePinWrong by remember(activeViewer?.id) { mutableStateOf<String?>(null) }
    var veraGateThen by remember { mutableStateOf<(() -> Unit)?>(null) }
    var veraGateWrong by remember { mutableStateOf<String?>(null) }
    fun veraGate(go: () -> Unit) {
        scope.launch {
            when (stremio.veraLocked()) {
                null -> VeraNotice.say(context, "Vera isn't ready yet. Try again in a moment.")
                false -> go()
                true -> if (stremio.veraUnlock(null)?.optBoolean("ok") == true) go() else veraGateThen = go
            }
        }
    }
    LaunchedEffect(activeViewer?.id, activeViewer?.kids) {
        when (stremio.veraLocked()) {
            false -> lockState = false
            true -> lockState = stremio.veraUnlock(null)?.optBoolean("ok") != true
            null -> {
                lockState = true
                VeraNotice.say(context, "Vera isn't ready yet. Try again in a moment.")
                onBack?.invoke()
            }
        }
    }
    // Vera: a stremio:// addon link (VeraAddonLink) opens the add dialog with it filled in; on a kids profile
    // the parental PIN comes first, as Profile → Addons asks
    var veraLink by remember { mutableStateOf("") }
    var veraPinFor by remember { mutableStateOf<String?>(null) }
    val veraPending by com.notdxbi.dxbi.tv.phone.VeraAddonLink.pending.collectAsState()
    LaunchedEffect(veraPending) {
        val link = veraPending ?: return@LaunchedEffect
        com.notdxbi.dxbi.tv.phone.VeraAddonLink.pending.value = null
        when (stremio.veraLocked()) {
            null -> {
                VeraNotice.say(context, "Vera isn't ready yet. Open the addon's link again in a moment.")
                onBack?.invoke()
            }
            false -> { lockState = false; veraLink = link; adding = true }
            true -> if (stremio.veraUnlock(null)?.optBoolean("ok") == true) { lockState = false; veraLink = link; adding = true } else veraPinFor = link
        }
    }
    // (a wrong PIN keeps the dialog open with a red line under the field, not a toast behind its scrim)
    var veraPinWrong by remember { mutableStateOf<String?>(null) }
    veraPinFor?.let { link ->
        com.notdxbi.dxbi.tv.phone.ui.settings.PinDialog(
            "Addons need the parental PIN.",
            error = veraPinWrong,
            onCancel = {
                veraPinFor = null
                veraPinWrong = null
                scope.launch {
                    if (stremio.veraLocked() != false) onBack?.invoke()
                }
            },
        ) { pin ->
            veraPinWrong = null
            scope.launch {
                val r = stremio.veraUnlock(pin)
                val lockout = com.notdxbi.dxbi.tv.phone.ui.settings.veraPinLockoutMessage(r)
                if (r?.optBoolean("ok") == true) {
                    lockState = false
                    veraPinFor = null
                    veraLink = link
                    adding = true
                } else if (lockout != null) {
                    veraPinWrong = lockout
                } else {
                    veraPinWrong = "That isn't the parental PIN."
                }
            }
        }
    }
    veraGateThen?.let { go ->
        com.notdxbi.dxbi.tv.phone.ui.settings.PinDialog(
            "Addons need the parental PIN.",
            error = veraGateWrong,
            onCancel = {
                veraGateThen = null
                veraGateWrong = null
                scope.launch {
                    if (stremio.veraLocked() != false) onBack?.invoke()
                }
            },
        ) { pin ->
            veraGateWrong = null
            scope.launch {
                val r = stremio.veraUnlock(pin)
                if (r?.optBoolean("ok") == true) {
                    lockState = false
                    veraGateThen = null
                    go()
                } else {
                    veraGateWrong = com.notdxbi.dxbi.tv.phone.ui.settings.veraPinLockoutMessage(r)
                        ?: "That isn't the parental PIN."
                }
            }
        }
    }
    val remote by stremio.remoteAddons.collectAsState()

    LaunchedEffect(list, lockState) {
        if (lockState != false) return@LaunchedEffect
        if (list == 0) stremio.loadAddons() else stremio.loadRemoteAddons(if (list == 1) "official" else "community")
    }
    fun say(text: String) = VeraNotice.say(context, text)
    fun act(addon: Addon, install: Boolean) {
        busy = addon.transportUrl
        scope.launch {
            val problem = if (install) stremio.install(addon) else stremio.uninstall(addon)
            busy = null
            say(problem ?: if (install) "${addon.name} installed" else "${addon.name} removed")
            if (list != 0) stremio.loadRemoteAddons(if (list == 1) "official" else "community")
        }
    }

    val installedUrls = remember(installed) { installed.map { it.transportUrl }.toSet() }
    val shown = remember(list, installed, remote, installedUrls) {
        Addon.dedupe(
            if (list == 0) installed
            else remote?.optJSONArray("items").objects().map(Addon::from).map { it.copy(installed = it.transportUrl in installedUrls) },
        )
    }
    val loading = list != 0 && (remote == null || remote?.optString("state") == "Loading")

    Column(Modifier.fillMaxSize().then(com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.ground()).windowInsetsPadding(WindowInsets.safeDrawing)) {
        ScreenTitle("Addons", onBack) {
            if (lockState == false) {
                IconButton(modifier = Modifier.veraPress(0.92f), onClick = { veraGate { veraLink = ""; adding = true } }) { Icon(VeraUiIcons.Add, contentDescription = "Add from a link", tint = Dx.Text) }
            }
        }
        if (lockState != false) {
            if (lockState == null) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Dx.Accent) }
            } else if (veraPinFor == null && veraGateThen == null) {
                com.notdxbi.dxbi.tv.phone.ui.settings.PinDialog(
                    "Addons need the parental PIN.",
                    error = gatePinWrong,
                    onCancel = { gatePinWrong = null; onBack?.invoke() },
                ) { pin ->
                    gatePinWrong = null
                    scope.launch {
                        val r = stremio.veraUnlock(pin)
                        if (r?.optBoolean("ok") == true) lockState = false
                        else gatePinWrong = com.notdxbi.dxbi.tv.phone.ui.settings.veraPinLockoutMessage(r)
                            ?: "That isn't the parental PIN."
                    }
                }
            }
            return@Column
        }
        Choices(listOf("Installed", "Official", "Community"), list) { list = it }
        Spacer(Modifier.height(VeraSpace.sm))
        // (a sideways swipe on the list goes to the next of these tabs: the phone's one tab swipe, VeraTabPager)
        val typePager = rememberVeraTabPager(ADDON_TYPES.map { it.first }, type.toString()) { type = it.toInt() }
        VeraTypeTabs(
            ADDON_TYPES, type.toString(), { type = it.toInt() }, Modifier.padding(horizontal = VeraSpace.tabsInset),
            pagerProgress = typePager.progress,
        )
        Spacer(Modifier.height(VeraSpace.sm))
        VeraTabPager(typePager, Modifier.fillMaxSize()) { key, _ ->
            val wanted = listOf(null, "movie", "series")[key.toInt()]
            val addons = shown.filter { wanted == null || wanted in it.types }
            val addonKeys = remember(addons) { veraUniqueKeys(addons) { it.transportUrl } }
            LazyColumn(
                Modifier.fillMaxSize(),
                contentPadding = PaddingValues(start = Gutter, end = Gutter, top = VeraSpace.xs, bottom = VeraSpace.xxl + LocalBarSpace.current),
                verticalArrangement = Arrangement.spacedBy(VeraSpace.md),
            ) {
                if (loading) item { Box(Modifier.fillMaxWidth().padding(VeraSpace.xxl), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Dx.Accent) } }
                itemsIndexed(addons, key = { i, _ -> addonKeys[i] }) { _, a ->
                    AddonCard(
                        veraItem(),
                        a,
                        busy = busy == a.transportUrl,
                        onConfigure = {
                            veraGate {
                                a.safeConfigureUrl?.let { url ->
                                    runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }
                                }
                            }
                        },
                        onInstall = { veraGate { act(a, install = true) } },
                        onUninstall = { veraGate { removing = a } },
                    )
                }
            }
        }
    }

    if (adding) {
        var link by remember { mutableStateOf(veraLink) }
        var problem by remember { mutableStateOf<String?>(null) }
        var working by remember { mutableStateOf(false) }
        // (Cancel and a tap outside wait while installing; "Addon installed" is said after the dialog closes)
        VeraDialog(
            title = "Add an addon",
            onDismiss = { if (!working) adding = false },
            confirmLabel = if (working) "Installing…" else "Install",
            confirmEnabled = !working && link.isNotBlank(),
            onConfirm = {
                working = true
                problem = null
                scope.launch {
                    if (stremio.veraLocked() != false) {
                        working = false
                        adding = false
                        veraGate { veraLink = link; adding = true }
                        return@launch
                    }
                    val failed = stremio.installFromLink(link)
                    working = false
                    if (failed == null) { adding = false; say("Addon installed") } else problem = failed
                }
            },
        ) {
            Column {
                Text("Paste the addon's link (it usually ends in manifest.json).", color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
                Spacer(Modifier.height(VeraSpace.md))
                OutlinedTextField(link, { link = it }, singleLine = true, placeholder = { Text("https://…/manifest.json") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri), modifier = Modifier.fillMaxWidth())
                problem?.let { Text(it, color = VeraTokens.DestructiveSoft, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = VeraSpace.sm)) }
            }
        }
    }

    removing?.let { a ->
        VeraDialog(
            title = "Uninstall ${a.name}?",
            onDismiss = { removing = null },
            confirmLabel = "Uninstall",
            confirmColor = com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens.Destructive,
            onConfirm = { removing = null; act(a, install = false) },
        ) { Text("Its catalogs and streams will be gone from Vera on all your devices.") }
    }
}

@Composable
private fun AddonCard(modifier: Modifier, a: Addon, busy: Boolean, onConfigure: () -> Unit, onInstall: () -> Unit, onUninstall: () -> Unit) {
    Column(modifier.fillMaxWidth().clip(RoundedCornerShape(VeraRadius.Sheet)).background(com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.card()).padding(VeraSpace.lg)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(52.dp).clip(RoundedCornerShape(VeraRadius.Control)).background(Dx.Raised), contentAlignment = Alignment.Center) {
                // (the puzzle piece until the logo arrives, or when there's none; logos are any shape, so fitted whole)
                var logoShown by remember(a.logo) { mutableStateOf(false) }
                if (!logoShown) Icon(VeraUiIcons.AddonsOff, contentDescription = null, tint = Dx.Faint)
                if (a.logo != null) AsyncImage(
                    model = a.logo,
                    contentDescription = null,
                    contentScale = ContentScale.Fit,
                    onSuccess = { logoShown = true },
                    modifier = Modifier.fillMaxSize().padding(VeraSpace.xs),
                )
            }
            Spacer(Modifier.width(VeraSpace.lg))
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(a.name, color = Dx.Text, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                    if (a.installed) Icon(VeraUiIcons.Check, contentDescription = "Installed", tint = Dx.Accent, modifier = Modifier.padding(start = VeraSpace.sm).size(18.dp))
                }
                Text(a.types.joinToString(", ") { typeName(it) }, color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
            }
            if (a.version.isNotEmpty()) Text("v${a.version}", color = Dx.Faint, style = MaterialTheme.typography.labelMedium)
        }
        if (a.description.isNotBlank()) {
            Spacer(Modifier.height(VeraSpace.md))
            Text(a.description, color = Dx.Muted, style = MaterialTheme.typography.bodyMedium, maxLines = 3, overflow = TextOverflow.Ellipsis)
        }
        val canRemove = a.installed && !a.protected
        if (a.configurable || canRemove || !a.installed) {
            Spacer(Modifier.height(VeraSpace.lg))
            Row(horizontalArrangement = Arrangement.spacedBy(VeraSpace.md)) {
                if (a.configurable) OutlineButton("Configure", Modifier.weight(1f), said = "Configure ${a.name}", onClick = onConfigure)
                when {
                    busy -> Box(Modifier.weight(1f).height(42.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Dx.Accent, modifier = Modifier.size(20.dp), strokeWidth = 2.dp) }
                    canRemove -> OutlineButton("Uninstall", Modifier.weight(1f), quiet = true, said = "Uninstall ${a.name}", onClick = onUninstall)
                    !a.installed && !a.configurationRequired -> OutlineButton("Install", Modifier.weight(1f), filled = true, onClick = onInstall)
                }
            }
        }
    }
}

private fun typeName(t: String) = when (t) {
    "movie" -> "Films"
    "series" -> "Series"
    "tv" -> "TV"
    "channel" -> "Channels"
    // (Vera: an addon's own types in words: "anime.movie" is "Anime films")
    else -> t.split('.', '_').filter { it.isNotBlank() }.joinToString(" ") { when (it.lowercase()) { "movie", "movies" -> "films"; "series" -> "series"; else -> it } }.replaceFirstChar { it.uppercase() }
}

@Composable
fun OutlineButton(label: String, modifier: Modifier = Modifier, filled: Boolean = false, quiet: Boolean = false, said: String? = null, onClick: () -> Unit) {
    Box(
        modifier.height(42.dp).veraPress(0.96f).clip(CircleShape).background(if (filled) VeraTokens.LightSurface else Color.Transparent)
            .border(1.dp, if (filled) VeraTokens.LightSurface else Dx.Muted.copy(alpha = .55f), CircleShape).clickable(onClick = onClick)
            .then(if (said != null) Modifier.semantics { contentDescription = said } else Modifier),
        contentAlignment = Alignment.Center,
    ) { Text(label, color = if (filled) VeraTokens.OnLight else if (quiet) Dx.Muted else Dx.Text, style = MaterialTheme.typography.labelLarge) }
}

// ---------------------------------------------------------------------------------------------------
// Library: everything added or watched

@Composable
fun LibraryScreen(stremio: Stremio, onBack: (() -> Unit)?, onOpen: (Title) -> Unit, onPlay: (Title) -> Unit = onOpen, onSearch: () -> Unit = {}, onEditCategories: () -> Unit = {}) {
    Column(Modifier.fillMaxSize().then(com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.ground()).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))) {
        VeraLibrary(stremio, onBack, onOpen, onPlay, onSearch, onEditCategories) // Vera: Search and an order (VeraLibrary.kt)
    }
}


