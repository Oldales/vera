package com.notdxbi.dxbi.tv.tvui.settings

import android.content.Context
import android.os.Build
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import com.notdxbi.dxbi.tv.BuildConfig
import com.notdxbi.dxbi.tv.MainActivity
import com.notdxbi.dxbi.tv.Updates
import com.notdxbi.dxbi.tv.phone.Addon
import com.notdxbi.dxbi.tv.phone.Setting
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.library.VeraLibraryCategories
import com.notdxbi.dxbi.tv.phone.ui.settings.VeraSettingsMemory
import com.notdxbi.dxbi.tv.phone.ui.settings.VeraSettingsState
import com.notdxbi.dxbi.tv.phone.ui.settings.aiStatusLineOf
import com.notdxbi.dxbi.tv.phone.ui.settings.nameOf
import com.notdxbi.dxbi.tv.phone.ui.settings.stremioSetting
import com.notdxbi.dxbi.tv.phone.ui.settings.whyBlocked
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiMood
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUpdatePrompt
import com.notdxbi.dxbi.tv.playback.VeraGestures
import com.notdxbi.dxbi.tv.playback.VeraNetBudget
import com.notdxbi.dxbi.tv.playback.VeraNetSpeed
import com.notdxbi.dxbi.tv.playback.veraLimitNote
import com.notdxbi.dxbi.tv.tvui.LocalTvShell
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvShell
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.focus.TvBack
import com.notdxbi.dxbi.tv.tvui.focus.TvColumn
import com.notdxbi.dxbi.tv.tvui.focus.TvHere
import com.notdxbi.dxbi.tv.tvui.focus.TvLand
import com.notdxbi.dxbi.tv.tvui.focus.TvPlace
import com.notdxbi.dxbi.tv.tvui.focus.TvRoute
import com.notdxbi.dxbi.tv.tvui.focus.TvRowOf
import com.notdxbi.dxbi.tv.tvui.focus.TvStep
import com.notdxbi.dxbi.tv.tvui.parts.TvButton
import com.notdxbi.dxbi.tv.tvui.parts.TvComing
import com.notdxbi.dxbi.tv.tvui.parts.TvIcons
import com.notdxbi.dxbi.tv.tvui.parts.TvMessage
import com.notdxbi.dxbi.tv.tvui.parts.TvOnPhone
import com.notdxbi.dxbi.tv.tvui.parts.TvRail
import com.notdxbi.dxbi.tv.tvui.parts.TvSetting
import com.notdxbi.dxbi.tv.tvui.stats.TvDeleteHistory
import com.notdxbi.dxbi.tv.tvui.px
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import org.json.JSONObject

/** One row displayed in the right-hand Settings panel. */
private sealed interface PanelItem {
    val id: String
    val groupHeader: String?
    val firstInGroup: Boolean
    val firstInPanel: Boolean

    data class OfSetting(
        override val id: String,
        override val groupHeader: String?,
        override val firstInGroup: Boolean,
        override val firstInPanel: Boolean,
        val setting: Setting,
        val blocked: String?,
        val value: String?,
        val subtitle: String?,
    ) : PanelItem

    data class OfAddon(
        override val id: String,
        override val groupHeader: String?,
        override val firstInGroup: Boolean,
        override val firstInPanel: Boolean,
        val addon: Addon,
    ) : PanelItem

    data class OfAction(
        override val id: String,
        override val groupHeader: String?,
        override val firstInGroup: Boolean,
        override val firstInPanel: Boolean,
        val title: String,
        val subtitle: String?,
        val value: String? = null,
        val more: Boolean = true,
        val press: () -> Unit,
    ) : PanelItem
}

/** Native TV Settings screen (Scene 17): left rail + right panel, real phone/engine settings. */
@Composable
internal fun TvSettingsPage(route: TvRoute) {
    val shell = LocalTvShell.current
    val host = shell.host
    val stremio = shell.stremio
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    val viewer by stremio.viewer.collectAsState()
    val viewerId = viewer?.id
    val kids = viewer?.kids == true
    val guest by stremio.guest.collectAsState()
    val account by stremio.account.collectAsState()
    val showAccount = tvShowAccountRow(guest = guest || account?.signedIn != true)

    // Defensive lock guard (matches VeraSettings.kt & TvSettingsSpec.lean): fails closed on null
    var lockState by remember(viewerId) { mutableStateOf<Boolean?>(if (kids) true else null) }
    LaunchedEffect(viewerId, kids) {
        if (!stremio.ready.value) stremio.ready.first { it }
        val locked = stremio.veraLocked()
        val autoUnlocked = if (locked == true) stremio.veraUnlock(null)?.optBoolean("ok") == true else false
        when (tvResolveSettingsLock(locked, autoUnlocked)) {
            TvSettingsLockDecision.ALLOW -> lockState = false
            TvSettingsLockDecision.PROMPT_PIN -> {
                lockState = true
                host.open(TvSettingsPinDialog("Settings need the parental PIN.") { lockState = false })
            }
            TvSettingsLockDecision.FAIL_CLOSED_BACK -> {
                lockState = true
                shell.say("Vera isn't ready yet. Try again in a moment.")
                host.update(host.nav.previous())
            }
        }
    }

    if (lockState == true) {
        SettingsLockedGate(route) {
            host.open(TvSettingsPinDialog("Settings need the parental PIN.") { lockState = false })
        }
        return
    }

    val settings = remember(viewerId) { VeraSettingsState(stremio, viewerId, scope) }
    var readAttempt by remember(viewerId) { mutableIntStateOf(0) }
    var readFailed by remember(viewerId) { mutableStateOf(false) }
    var vaultConfigured by remember(viewerId) {
        mutableStateOf(if (VeraSettingsMemory.viewer == viewerId) VeraSettingsMemory.vaultConfigured else false)
    }
    var syncServerStored by remember(viewerId) { mutableStateOf("") }
    var syncServerActive by remember(viewerId) { mutableStateOf("") }
    var syncServerFull by remember(viewerId) { mutableStateOf("") }

    LaunchedEffect(viewerId, lockState, readAttempt) {
        if (lockState != false) return@LaunchedEffect
        readFailed = false
        try {
            settings.read(tvSettingsLeaveOut(Build.VERSION.SDK_INT))
            if (settings.list.isNullOrEmpty()) readFailed = true
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            readFailed = true
        }
        if (showAccount) {
            val vaultInfo = runCatching { stremio.veraCall("phone.veraSyncVault", "show") as? JSONObject }.getOrNull()
            val hasVault = !vaultInfo?.optString("key").isNullOrEmpty()
            vaultConfigured = hasVault
            if (VeraSettingsMemory.viewer == viewerId) VeraSettingsMemory.vaultConfigured = hasVault
            val syncInfo = runCatching { stremio.veraCall("phone.veraSyncServer", "show") as? JSONObject }.getOrNull()
            if (syncInfo != null) {
                syncServerStored = syncInfo.optString("stored").orEmpty()
                syncServerActive = syncInfo.optString("active").orEmpty()
                syncServerFull = syncInfo.optString("full").orEmpty()
            }
        }
    }
    LaunchedEffect(viewerId, kids) { settings.readAdult(kids) }
    LaunchedEffect(viewerId) { stremio.loadAddons() }
    LaunchedEffect(viewerId) { runCatching { VeraLibraryCategories.load(stremio, viewerId) } }

    var netBudget by remember { mutableStateOf<VeraNetBudget?>(null) }
    LaunchedEffect(Unit) {
        while (true) {
            netBudget = withContext(Dispatchers.IO) { runCatching { VeraNetSpeed.peek(context) }.getOrNull() }
            delay(5000)
        }
    }

    val stremioSettings by stremio.profileSettings.collectAsState()
    val server by stremio.streamingServer.collectAsState()
    val addons by stremio.installedAddons.collectAsState()
    val libraryCats by VeraLibraryCategories.state.collectAsState()
    val availableUpdate by VeraUpdatePrompt.availableVersion.collectAsState()
    LaunchedEffect(stremioSettings) { settings.answered(stremioSettings) }

    val loaded = settings.list
    val byKey = remember(loaded) { loaded.orEmpty().associateBy { it.key } }
    val sections = remember(loaded) { tvSettingsSectionsWith(loaded.orEmpty()) }

    var secIndex by rememberSaveable(route.arg) { mutableIntStateOf(tvSettingsSectionIndex(route.arg)) }
    var secVisit by remember { mutableIntStateOf(0) }
    val safeSecIndex = secIndex.coerceIn(0, sections.lastIndex.coerceAtLeast(0))
    val activeSection = sections[safeSecIndex]
    val panelGroupId = "p-${activeSection.id}-$secVisit"
    val railState = rememberLazyListState()
    val panelState = rememberLazyListState()

    LaunchedEffect(safeSecIndex) { panelState.scrollToItem(0) }

    val replaySubs = VeraGestures.REPLAY_SUBS
    var replaySubsOn by remember { mutableStateOf(VeraGestures.on(context, replaySubs.key)) }
    var resumeSameOn by remember { mutableStateOf(VeraGestures.on(context, "resumeSame")) }
    val veraAccentKey by Dx.veraAccentKey
    val startScreenStyle by VeraLook.startScreenStyle
    val lumiAppearance by VeraLook.lumiAppearance
    val veraSearchAi by VeraLook.searchAi
    val libraryCatNames = libraryCats.takeIf { it.viewer == viewerId }?.list.orEmpty().joinToString(", ") { it.name }.ifEmpty { null }
    val serverState = server?.optString("state")

    fun stremioValue(key: String): Any? = settings.stremioValue(key, stremioSettings)

    fun own(key: String): Setting? = when {
        key == "look.accent" -> Setting(
            key, "select", "Accent colour",
            "Used for highlights, progress bars and ratings.", "",
            VeraLook.ACCENT_CHOICES.map { it.first to it.second }, veraAccentKey,
        )
        key == "look.startScreen" -> Setting(
            key, "select", "Video loading screen",
            "What shows while a stream starts.", "",
            VeraLook.START_SCREEN_STYLES.map { it.first to it.second }, startScreenStyle,
        )
        key == "go.lumiCustomise" -> Setting(
            key, "link", "Dress Lumi",
            "Pick a look on your phone and it shows here", "", emptyList(), null,
        )
        key == "go.customise" -> Setting(
            key, "link", "Order and hide rows",
            "Hold OK to pick a row up, then move it", "", emptyList(), null,
        )
        key == "go.libraryCategories" -> Setting(
            key, "link", "Edit categories",
            "Order, rename and delete categories", "", emptyList(), libraryCatNames,
        )
        key == "gesture.replaySubs" -> Setting(
            key, "toggle", replaySubs.label, replaySubs.description, "", emptyList(), replaySubsOn,
        )
        key == "gesture.resumeSame" -> Setting(
            key, "toggle", "Resume the same stream",
            "Plays the stream you used last time", "", emptyList(), resumeSameOn,
        )
        key == "go.server" -> Setting(
            key, "link", "Streaming server",
            (stremioValue("streamingServerUrl") as? String)?.ifBlank { null }?.let {
                "$it · " + when (serverState) {
                    "Ready" -> "connected"
                    "Loading" -> "checking…"
                    else -> "not answering"
                }
            } ?: "Set up on your phone", "", emptyList(), null,
        )
        key == "go.forgetSpeeds" -> Setting(
            key, "link", "Forget learned speeds",
            "Start fresh: learn each network again from your next videos", "", emptyList(), null,
        )
        key == "go.forgetFails" -> Setting(
            key, "link", "Forget failed stream kinds",
            "Play again the kinds of stream this TV couldn't decode", "", emptyList(), null,
        )
        key == "viewer.adultContent" -> settings.adultOn?.takeUnless { kids }?.let { on ->
            Setting(
                key, "toggle", "Adult titles",
                "In Discover, Search, Moods and For you", "", emptyList(), on,
            )
        }
        key == "go.syncVault" -> Setting(
            key, "link", "Same keys on all devices",
            "Encrypted before they leave this TV", "", emptyList(), vaultConfigured,
        )
        key == "look.searchAi" -> Setting(
            key, "toggle", "AI search",
            "Slower: can take 20 seconds or more", "", emptyList(), veraSearchAi,
        )
        key == "go.syncServer" -> Setting(
            key, "link", "Sync server",
            "Built-in default, custom self-hosted URL, or local-only", "", emptyList(), null,
        )
        key == "go.deleteHistory" -> Setting(
            key, "link", "Delete all history",
            "Start your stats and History again for this profile", "", emptyList(), null,
        )
        key == "go.reportProblem" -> Setting(
            key, "link", "Report a problem",
            "Send recent errors from this TV", "", emptyList(), null,
        )
        key.startsWith("st.") -> stremioSetting(key) { stremioValue(it) }
        else -> null
    }

    fun pick(s: Setting, value: Any?) {
        when {
            s.key == "look.accent" -> (value as? String)?.let { stremio.veraSetAccent(it) }
            s.key == "look.startScreen" -> (value as? String)?.let { VeraLook.setStartScreenStyle(it) }
            s.key == "look.searchAi" -> VeraLook.setSearchAi(value == true)
            s.key == "gesture.replaySubs" -> {
                VeraGestures.set(context, replaySubs.key, value == true)
                replaySubsOn = value == true
            }
            s.key == "gesture.resumeSame" -> {
                VeraGestures.set(context, "resumeSame", value == true)
                resumeSameOn = value == true
            }
            s.key == "viewer.adultContent" -> if (!kids) settings.saveAdult(value == true) {
                shell.say("Couldn't change Adult titles. Try again.")
            }
            s.key.startsWith("st.") -> settings.setStremio(s.key.removePrefix("st."), value)
            else -> settings.save(s, value)
        }
    }

    fun statusOf(key: String): String? = when (key) {
        "go.lumiCustomise" -> lumiAppearance.summaryLabel()
        "go.server" -> if (!(stremioValue("streamingServerUrl") as? String).isNullOrBlank()) when (serverState) {
            "Ready" -> "Connected"
            "Loading" -> "Checking…"
            else -> "Offline"
        } else null
        "go.syncServer" -> when {
            syncServerStored.equals("off", ignoreCase = true) || byKey["profileSync"]?.value == false -> "Off"
            syncServerFull.isNotEmpty() -> "Full"
            syncServerStored.isNotEmpty() -> "Custom"
            syncServerActive.isNotEmpty() -> "Default"
            else -> "Local only"
        }
        else -> null
    }

    fun openSetting(s: Setting) {
        val why = byKey.whyBlocked(s.key)
        if (why != null) {
            shell.say(tvAdaptText(why))
            return
        }
        when {
            s.type == "toggle" -> pick(s, s.value != true)
            s.type == "select" -> host.open(TvPickDrawer(s) { pick(s, it) })
            s.key == "go.customise" -> host.open(TvHomeRowsDrawer)
            s.key == "go.libraryCategories" -> host.open(TvEditCategoriesDrawer(viewerId))
            s.key == "go.deleteHistory" -> host.open(TvDeleteHistory(viewerId))
            s.key == "go.reportProblem" -> host.open(TvReportDrawer)
            s.key == "go.forgetSpeeds" -> {
                VeraNetSpeed.forget(context)
                netBudget = null
                shell.say("Learned speeds forgotten")
            }
            s.key == "go.forgetFails" -> shell.finish {
                val result = runCatching { stremio.veraCall("phone.veraForgetPlayFails") as? JSONObject }.getOrNull()
                val skipped = result?.optInt("skipped", 0) ?: 0
                val text = when {
                    result == null -> "Couldn't reach Vera's page: try again"
                    skipped == 1 -> "Forgotten: Play will try 1 skipped kind again"
                    skipped > 1 -> "Forgotten: Play will try $skipped skipped kinds again"
                    else -> "Forgotten: no kind of stream was being skipped"
                }
                shell.say(text)
            }
            tvNeedsPhoneInput(s) -> host.open(phonePromptFor(s))
        }
    }

    val panelItems = buildPanelItems(
        section = activeSection,
        loaded = loaded,
        readFailed = readFailed,
        showAccount = showAccount,
        kids = kids,
        addons = addons,
        byKey = byKey,
        netBudget = netBudget,
        availableUpdate = availableUpdate,
        context = context,
        shell = shell,
        own = ::own,
        statusOf = ::statusOf,
        onRetryRead = { readAttempt++ },
        onReloadAddons = { stremio.loadAddons() },
        onSignOut = {
            if (!kids) {
                host.open(TvSignOutDrawer)
            } else {
                // Only prompt for parental PIN if still locked; don't double-prompt after unlocking Settings
                shell.finish {
                    val locked = stremio.veraLocked()
                    val autoUnlocked = if (locked == true) stremio.veraUnlock(null)?.optBoolean("ok") == true else false
                    when (tvResolveSettingsLock(locked, autoUnlocked)) {
                        TvSettingsLockDecision.ALLOW -> host.open(TvSignOutDrawer)
                        TvSettingsLockDecision.PROMPT_PIN ->
                            host.open(TvSettingsPinDialog("Signing out needs the parental PIN.") { host.open(TvSignOutDrawer) })
                        TvSettingsLockDecision.FAIL_CLOSED_BACK ->
                            shell.say("Vera isn't ready yet. Try again in a moment.")
                    }
                }
            }
        },
    )

    val subtitle = when {
        activeSection.id == "about" && !showAccount -> "Version, updates"
        activeSection.id == "player" && Build.VERSION.SDK_INT < 31 -> "Clock, film frame rate"
        else -> activeSection.subtitle
    }

    TvPlace(
        key = route,
        start = "rl-$safeSecIndex",
        back = TvBack({ TvHere(panel = host.nav.current.shown?.startsWith("p-") == true) }) { step ->
            if (step == TvStep.TO_LIST) host.enter("rl")
        },
    ) {
        Row(
            Modifier.fillMaxSize().padding(start = 72.px, top = 134.px, end = 72.px),
            horizontalArrangement = Arrangement.spacedBy(84.px),
        ) {
            SettingsRail(
                sections = sections,
                selectedIndex = safeSecIndex,
                panelGroupId = panelGroupId,
                state = railState,
                onSelect = { i ->
                    if (i != secIndex) {
                        secIndex = i
                        secVisit++
                    }
                },
                onEnterPanel = { host.enter(panelGroupId) },
            )
            SettingsPanel(
                section = activeSection,
                subtitle = subtitle,
                panelGroupId = panelGroupId,
                items = panelItems,
                loading = loaded == null && panelItems.isEmpty() && activeSection.id !in setOf("addons", "about", "library"),
                state = panelState,
                onOpenSetting = ::openSetting,
                onOpenAddon = { host.open(TvAddonDrawer(it)) },
            )
        }
    }
}

@Composable
private fun SettingsLockedGate(route: TvRoute, onEnterPin: () -> Unit) {
    val host = LocalTvShell.current.host
    TvPlace(route, start = "lock-pin") {
        TvMessage(
            id = "lock",
            mood = LumiMood.Idle,
            title = "Settings are locked",
            text = "Enter the parental PIN to open Settings.",
        ) {
            TvButton("lock-pin", "Enter PIN", onEnterPin, primary = true)
            TvButton("lock-back", "Back", { host.update(host.nav.previous()) })
        }
    }
}

@Composable
private fun SettingsRail(
    sections: List<TvSettingSection>,
    selectedIndex: Int,
    panelGroupId: String,
    state: LazyListState,
    onSelect: (Int) -> Unit,
    onEnterPanel: () -> Unit,
) {
    val indexed = remember(sections) { sections.withIndex().toList() }
    val of = remember(indexed, selectedIndex) {
        TvRowOf("rl", indexed, selected = "rl-$selectedIndex", remembers = true) { it.index.toString() }
    }
    Box(Modifier.width(404.px).fillMaxHeight()) {
        TvColumn(
            id = "rail-col",
            land = TvLand.Within(20.px, 24.px),
            padding = PaddingValues(start = 4.px, end = 4.px, top = 4.px, bottom = 120.px),
            state = state,
        ) {
            lines(of, pane = "rail", right = panelGroupId) { item, id ->
                TvRail(
                    id = id,
                    text = item.value.name,
                    press = onEnterPanel,
                    icon = item.value.icon,
                    selected = item.index == selectedIndex,
                    landed = { onSelect(item.index) },
                )
            }
        }
    }
}

@Composable
private fun SettingsPanel(
    section: TvSettingSection,
    subtitle: String,
    panelGroupId: String,
    items: List<PanelItem>,
    loading: Boolean,
    state: LazyListState,
    onOpenSetting: (Setting) -> Unit,
    onOpenAddon: (Addon) -> Unit,
) {
    val of = remember(panelGroupId, items) {
        TvRowOf(panelGroupId, items, remembers = true) { it.id }
    }
    Box(Modifier.fillMaxSize()) {
        TvColumn(
            id = "panel-col",
            land = TvLand.Within(24.px, 40.px),
            padding = PaddingValues(start = 4.px, end = 4.px, top = 4.px, bottom = 120.px),
            state = state,
        ) {
            plain("head-${section.id}") {
                Column(Modifier.fillMaxWidth().padding(start = 24.px, end = 24.px, bottom = 28.px)) {
                    TvText(section.name, TvType.heading(38), maxLines = 1)
                    TvText(subtitle, TvType.ui(23), TvColour.Text2, Modifier.padding(top = 8.px), maxLines = 2)
                }
            }
            if (loading) {
                plain("loading-${section.id}") {
                    Column(Modifier.fillMaxWidth().padding(horizontal = 24.px, vertical = 16.px), verticalArrangement = Arrangement.spacedBy(16.px)) {
                        TvComing(count = 1, width = 1200.px, height = 84.px, corner = 28.px)
                        TvComing(count = 1, width = 1200.px, height = 84.px, corner = 28.px)
                        TvComing(count = 1, width = 1200.px, height = 84.px, corner = 28.px)
                    }
                }
            } else {
                lines(of, pane = "panel", left = "rl") { item, id ->
                    PanelRow(item, id, onOpenSetting, onOpenAddon)
                }
            }
        }
    }
}

@Composable
private fun PanelRow(
    item: PanelItem,
    id: String,
    onOpenSetting: (Setting) -> Unit,
    onOpenAddon: (Addon) -> Unit,
) {
    Column(Modifier.fillMaxWidth()) {
        if (item.groupHeader != null) {
            TvText(
                item.groupHeader!!,
                TvType.ui(22, FontWeight.SemiBold),
                TvColour.Text2,
                Modifier.padding(start = 24.px, end = 24.px, top = if (item.firstInPanel) 0.px else 30.px, bottom = 10.px),
                maxLines = 1,
            )
        }
        when (item) {
            is PanelItem.OfSetting -> {
                val s = item.setting
                val isToggle = s.type == "toggle"
                TvSetting(
                    id = id,
                    text = tvAdaptText(nameOf(s)),
                    press = { onOpenSetting(s) },
                    sub = item.subtitle,
                    value = if (isToggle) null else item.value,
                    on = if (isToggle) s.value == true else null,
                    more = !isToggle,
                    line = !item.firstInGroup,
                    enabled = item.blocked == null,
                )
            }
            is PanelItem.OfAddon -> {
                TvSetting(
                    id = id,
                    text = item.addon.name,
                    press = { onOpenAddon(item.addon) },
                    sub = tvAddonSubtitle(item.addon),
                    more = true,
                    line = !item.firstInGroup,
                )
            }
            is PanelItem.OfAction -> {
                TvSetting(
                    id = id,
                    text = item.title,
                    press = item.press,
                    sub = item.subtitle,
                    value = item.value,
                    more = item.more,
                    line = !item.firstInGroup,
                )
            }
        }
    }
}

private fun buildPanelItems(
    section: TvSettingSection,
    loaded: List<Setting>?,
    readFailed: Boolean,
    showAccount: Boolean,
    kids: Boolean,
    addons: List<Addon>,
    byKey: Map<String, Setting>,
    netBudget: VeraNetBudget?,
    availableUpdate: String?,
    context: Context,
    shell: TvShell,
    own: (String) -> Setting?,
    statusOf: (String) -> String?,
    onRetryRead: () -> Unit,
    onReloadAddons: () -> Unit,
    onSignOut: () -> Unit,
): List<PanelItem> {
    val out = mutableListOf<PanelItem>()
    var firstInPanel = true

    if (section.id == "addons") {
        val installed = Addon.dedupe(addons).map { it.copy(installed = true) }
        if (installed.isEmpty()) {
            out += PanelItem.OfAction(
                id = "addons-reload",
                groupHeader = "Installed",
                firstInGroup = true,
                firstInPanel = true,
                title = "No addons loaded yet",
                subtitle = "Press OK to check your installed addons again",
                more = true,
                press = onReloadAddons,
            )
            firstInPanel = false
        } else {
            installed.forEachIndexed { idx, addon ->
                out += PanelItem.OfAddon(
                    id = "ad-$idx-${addon.id.hashCode().toUInt().toString(36)}",
                    groupHeader = if (idx == 0) "Installed" else null,
                    firstInGroup = idx == 0,
                    firstInPanel = firstInPanel,
                    addon = addon,
                )
                firstInPanel = false
            }
        }
        out += PanelItem.OfAction(
            id = "addons-add",
            groupHeader = "Add",
            firstInGroup = true,
            firstInPanel = firstInPanel,
            title = "Add an addon",
            subtitle = "Paste its link on your phone",
            more = true,
            press = {
                shell.host.open(
                    TvOnPhone(
                        "Finish on your phone",
                        "In Vera on your phone, open Profile, then Addons, then Add. This TV updates as soon as you're done.",
                    ),
                )
            },
        )
        return out
    }

    if (section.id == "about") {
        out += PanelItem.OfAction(
            id = "version",
            groupHeader = "Vera",
            firstInGroup = true,
            firstInPanel = true,
            title = "Version",
            subtitle = availableUpdate?.let { "Vera $it is ready" } ?: "Check for updates",
            value = BuildConfig.VERSION_NAME,
            more = true,
            press = {
                val activity = context as? MainActivity
                if (activity != null) Updates.checkApp(activity, veraAsked = true)
                else shell.say("Couldn't check for updates right now.")
            },
        )
        if (showAccount) {
            out += PanelItem.OfAction(
                id = "signout",
                groupHeader = "Account",
                firstInGroup = true,
                firstInPanel = false,
                title = "Sign out",
                subtitle = null,
                more = true,
                press = onSignOut,
            )
        }
        return out
    }

    for ((gIdx, group) in section.groups.withIndex()) {
        val visible = group.keys.mapNotNull { key ->
            if (!showAccount && key in TV_ACCOUNT_ONLY_KEYS) return@mapNotNull null
            if (kids && key == "viewer.adultContent") return@mapNotNull null
            own(key) ?: byKey[key]
        }
        visible.forEachIndexed { rIdx, s ->
            val blocked = byKey.whyBlocked(s.key)
            val note = aiStatusLineOf(s) ?: if (s.key == "veraMaxRate" || s.key == "veraAdaptiveRate") {
                veraLimitNote(
                    s.key,
                    manual = (byKey["veraMaxRate"]?.value as? String)?.toDoubleOrNull()
                        ?: (byKey["veraMaxRate"]?.value as? Number)?.toDouble() ?: 0.0,
                    adaptiveOn = byKey["veraAdaptiveRate"]?.value != false,
                    budget = netBudget,
                )
            } else {
                null
            }
            out += PanelItem.OfSetting(
                id = "$gIdx-$rIdx-${tvControlId("s", s.key)}",
                groupHeader = if (rIdx == 0) group.name else null,
                firstInGroup = rIdx == 0,
                firstInPanel = firstInPanel,
                setting = s,
                blocked = blocked,
                value = tvSettingValue(s, statusOf(s.key)),
                subtitle = tvSettingSubtitle(s, blocked, note),
            )
            firstInPanel = false
        }
    }

    if (out.isEmpty() && (readFailed || loaded != null)) {
        out += PanelItem.OfAction(
            id = "retry",
            groupHeader = null,
            firstInGroup = true,
            firstInPanel = true,
            title = if (readFailed) "Couldn't load settings" else "Nothing to change here",
            subtitle = if (readFailed) "Press OK to try again" else "Check your connection or try again",
            more = true,
            press = onRetryRead,
        )
    }
    return out
}

private fun phonePromptFor(s: Setting): TvOnPhone = when (s.key) {
    "go.lumiCustomise" -> TvOnPhone(
        "Finish on your phone",
        "In Vera on your phone, open Settings, then Look & sound, then Customise Lumi. Your TV updates as soon as you're done.",
    )
    "go.syncVault" -> TvOnPhone(
        "Finish on your phone",
        "In Vera on your phone, open Settings, then AI & API keys, then Encrypted API-key sync. Keep a safe copy of your recovery key.",
    )
    "go.syncServer" -> TvOnPhone(
        "Finish on your phone",
        "In Vera on your phone, open Settings, then Privacy & sync, then Sync server. This TV updates when you're done.",
    )
    "go.server" -> TvOnPhone(
        "Finish on your phone",
        "In Vera on your phone, open Settings, then Streams, then Streaming server to paste its address.",
    )
    "veraStreamHide", "veraStreamPrefer" -> TvOnPhone(
        "Finish on your phone",
        "In Vera on your phone, open Settings, then Streams, then ${nameOf(s)}. This TV updates as soon as you're done.",
    )
    else -> TvOnPhone(
        "Finish on your phone",
        "In Vera on your phone, open Settings, then AI & API keys, then ${nameOf(s)}. Never type keys on a TV — this TV updates as soon as you're done.",
    )
}
