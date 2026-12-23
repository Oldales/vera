package com.notdxbi.dxbi.tv.phone.ui.settings

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.playback.VeraGestures
import com.notdxbi.dxbi.tv.playback.VeraNetBudget
import com.notdxbi.dxbi.tv.playback.VeraNetSpeed
import com.notdxbi.dxbi.tv.playback.veraLimitNote
import com.notdxbi.dxbi.tv.phone.Setting
import com.notdxbi.dxbi.tv.phone.Stremio
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import org.json.JSONObject
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.Gutter
import com.notdxbi.dxbi.tv.phone.ui.ScreenTitle
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraAppIcon
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.rememberViewerScope
import com.notdxbi.dxbi.tv.phone.ui.shared.rememberVeraCalmFade
import com.notdxbi.dxbi.tv.phone.ui.shared.veraStepIn
import com.notdxbi.dxbi.tv.phone.ui.shared.veraStepOut
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

@Composable
fun VeraSettingsScreen(stremio: Stremio, onBack: () -> Unit, onCustomiseHome: () -> Unit, initialSection: String? = null, onLibraryCategories: () -> Unit = {}) {
    val context = LocalContext.current
    val view = LocalView.current
    val me by VeraMe.me.collectAsState()
    val viewer = me?.id
    val scope = rememberViewerScope(viewer)
    // (last time's list at once, if it was this profile's; then the page's. Another profile starts again.)
    var list by remember(viewer) { mutableStateOf(VeraSettingsMemory.list.takeIf { VeraSettingsMemory.viewer == viewer }) }
    var vaultConfigured by remember(viewer) { mutableStateOf(if (VeraSettingsMemory.viewer == viewer) VeraSettingsMemory.vaultConfigured else false) }
    // (a sheet open when the profile changes closes, with what was typed in it)
    var sheet by remember(viewer) { mutableStateOf<String?>(null) }
    var vaultKey by remember(viewer) { mutableStateOf("") }
    var vaultAccount by remember(viewer) { mutableStateOf("") }
    var vaultError by remember(viewer) { mutableStateOf("") }
    var vaultNote by remember(viewer) { mutableStateOf("") }
    var vaultBusy by remember(viewer) { mutableStateOf(false) }
    var vaultLoading by remember(viewer) { mutableStateOf(false) }
    var vaultEdited by remember(viewer) { mutableStateOf(false) }
    val vaultLoadSeq = remember(viewer) { java.util.concurrent.atomic.AtomicInteger() }
    var syncServerStored by remember(viewer) { mutableStateOf("") }
    var syncServerBuiltIn by remember(viewer) { mutableStateOf("") }
    var syncServerActive by remember(viewer) { mutableStateOf("") }
    // (the account's room on the sync server is used up: what waits here, in words)
    var syncServerFull by remember(viewer) { mutableStateOf("") }
    var syncServerDraft by remember(viewer) { mutableStateOf("") }
    var syncServerError by remember(viewer) { mutableStateOf("") }
    var syncServerBusy by remember(viewer) { mutableStateOf(false) }
    var syncServerLoading by remember(viewer) { mutableStateOf(false) }
    var syncServerEdited by remember(viewer) { mutableStateOf(false) }
    val syncServerLoadSeq = remember(viewer) { java.util.concurrent.atomic.AtomicInteger() }
    val directSection = remember(initialSection) { initialSection?.ifBlank { null } }
    var section by rememberSaveable { mutableStateOf<String?>(directSection) }
    var query by rememberSaveable { mutableStateOf("") }
    // Defensive lock guard: even a direct route push cannot load or expose Vault key, API keys, or sync server while locked
    var lockState by remember(viewer) { mutableStateOf<Boolean?>(if (me?.kids == true) true else null) }
    var gatePinWrong by remember(viewer) { mutableStateOf<String?>(null) }
    LaunchedEffect(viewer, me?.kids) {
        if (!stremio.ready.value) stremio.ready.first { it }
        when (stremio.veraLocked()) {
            false -> lockState = false
            true -> lockState = stremio.veraUnlock(null)?.optBoolean("ok") != true
            null -> {
                lockState = true
                VeraNotice.say(context, "Vera isn't ready yet. Try again in a moment.")
                onBack()
            }
        }
    }
    LaunchedEffect(viewer, lockState) {
        if (lockState != false) return@LaunchedEffect
        if (!stremio.ready.value) stremio.ready.first { it }
        val fresh = stremio.settings().filter { it.key !in NOT_ON_PHONE }
        if (fresh.isNotEmpty()) {
            list = fresh
            VeraSettingsMemory.list = fresh
            VeraSettingsMemory.viewer = viewer
        } else if (list == null) {
            list = emptyList()
        }
        val vaultInfo = runCatching { stremio.veraCall("phone.veraSyncVault", "show") as? JSONObject }.getOrNull()
        val hasVault = !vaultInfo?.optString("key").isNullOrEmpty()
        vaultConfigured = hasVault
        if (VeraSettingsMemory.viewer == viewer) VeraSettingsMemory.vaultConfigured = hasVault
        val syncInfo = runCatching { stremio.veraCall("phone.veraSyncServer", "show") as? JSONObject }.getOrNull()
        if (syncInfo != null) {
            syncServerStored = syncInfo.optString("stored").orEmpty()
            syncServerBuiltIn = syncInfo.optString("builtIn").orEmpty()
            syncServerActive = syncInfo.optString("active").orEmpty()
            syncServerFull = syncInfo.optString("full")
        }
    }
    // (this viewer's 18+ opt-in; custom moods' per-mood 18+ switch depends on this being on: null while unknown and on kids viewers,
    // which can't turn it on, so the switch isn't shown there)
    var adultOn by remember(viewer) { mutableStateOf<Boolean?>(null) }
    var adultSaving by remember(viewer) { mutableStateOf(false) }
    LaunchedEffect(viewer, me?.kids) {
        adultOn = null
        if (me?.kids == true) return@LaunchedEffect
        val v = viewer ?: return@LaunchedEffect
        if (!stremio.ready.value) stremio.ready.first { it }
        val state = try {
            stremio.veraCallForViewer(v, "phone.veraMoodsState") as? JSONObject
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
        if (stremio.viewer.value?.id != v) return@LaunchedEffect
        adultOn = state?.optJSONObject("adultContent")?.takeIf { it.optBoolean("available") }?.optBoolean("on")
    }
    // (the network's learned budget, for the limit lines: what the next pick would get, read without changing it, every few seconds)
    var netBudget by remember { mutableStateOf<VeraNetBudget?>(null) }
    LaunchedEffect(Unit) {
        while (true) {
            netBudget = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { runCatching { VeraNetSpeed.peek(context) }.getOrNull() }
            kotlinx.coroutines.delay(5000)
        }
    }
    val calmFade = rememberVeraCalmFade()
    fun show(name: String?) {
        calmFade.leave()
        section = name
    }
    // (Back: out of a section, then out of a search, then the page; direct deep-link returns straight to caller)
    val goBack: () -> Unit = {
        when {
            section != null && section == directSection -> onBack()
            section != null -> show(null)
            query.isNotEmpty() -> query = ""
            else -> onBack()
        }
    }
    BackHandler(enabled = (section != null && section != directSection) || query.isNotEmpty(), onBack = goBack)

    fun saveDx(s: Setting, value: Any?) {
        list = list?.map { if (it.key == s.key) it.copy(value = value) else it }
        VeraSettingsMemory.list = list
        scope.launch { stremio.saveSetting(s.key, value) }
    }

    // Stremio's settings: shown as chosen at once, until Stremio's own answer says the same (or, when it
    // doesn't within 5 s, what Stremio has: a change that didn't go through doesn't look as if it had)
    val stremioSettings by stremio.profileSettings.collectAsState()
    val server by stremio.streamingServer.collectAsState()
    // (each profile's own: a choice made just before a switch isn't shown on the next profile)
    var chosenNow by remember(viewer) { mutableStateOf(mapOf<String, Any?>()) }
    LaunchedEffect(stremioSettings) {
        chosenNow = chosenNow.filterNot { (k, v) -> stremioSettings.opt(k).let { now -> now == v || (now == JSONObject.NULL && v == null) || (now is Number && v is Number && now.toLong() == v.toLong()) } }
    }
    fun stremioValue(key: String): Any? = if (key in chosenNow) chosenNow[key] else stremioSettings.opt(key).takeUnless { it == JSONObject.NULL }
    val asked = remember(viewer) { java.util.concurrent.atomic.AtomicInteger() }
    val askedFor = remember(viewer) { HashMap<String, Int>() }
    fun setStremio(key: String, value: Any?) {
        val n = asked.incrementAndGet()
        askedFor[key] = n
        chosenNow = chosenNow + (key to value)
        stremio.updateSettings(JSONObject().put(key, value ?: JSONObject.NULL))
        scope.launch {
            kotlinx.coroutines.delay(5000)
            if (askedFor[key] == n) chosenNow = chosenNow - key
        }
    }
    fun stremioNumber(key: String, fallback: Long) = (stremioValue(key) as? Number)?.toLong() ?: fallback

    // Vera's own: where videos play, the gestures (and Continue Watching's same stream), the look
    val other by stremio.playInOtherApp.collectAsState()
    var gestureOn by remember { mutableStateOf(VeraGestures.state(context)) }
    // (the player's gestures guide: seen on this phone, or waiting for the next video)
    var guideSeen by remember { mutableStateOf(VeraGestures.guideSeen(context)) }
    val veraTheme by VeraLook.theme
    val veraAccentKey by Dx.veraAccentKey
    val veraPremium by VeraLook.premium
    val veraBar by VeraLook.barOpacity
    val veraPosterColour by VeraLook.posterColour
    val veraSearchAi by VeraLook.searchAi
    val veraPosterLabels by VeraLook.posterLabels
    val combinedRating by VeraLook.combinedRating
    val startScreenStyle by VeraLook.startScreenStyle
    val lumiAppearance by VeraLook.lumiAppearance
    val appIcon by VeraLook.appIcon
    val libraryAddTo by VeraLook.libraryAddTo
    val librarySelect by VeraLook.librarySelect
    // (Edit categories' summary lists the viewer's categories, Round 2: "Comfort, Date night, Rewatch")
    val libraryCats by com.notdxbi.dxbi.tv.phone.ui.library.VeraLibraryCategories.state.collectAsState()
    LaunchedEffect(viewer) { runCatching { com.notdxbi.dxbi.tv.phone.ui.library.VeraLibraryCategories.load(stremio, viewer) } }
    val libraryCatNames = libraryCats.takeIf { it.viewer == viewer }?.list.orEmpty().joinToString(", ") { it.name }.ifEmpty { null }
    val serverState = server?.optString("state")
    val serverUp = serverState == "Ready"
    val serverLoading = serverState == "Loading"

    fun own(key: String): Setting? = when {
        key == "playIn" -> Setting(key, "select", "Play videos in", "Vera's player, or another app on this phone (VLC, mpv, MX Player…).", "", listOf(false to "Vera's player", true to "Another app (ask which)"), other)
        key.startsWith("gesture.") -> VeraGestures.ALL.firstOrNull { it.key == key.removePrefix("gesture.") }?.let { g ->
            Setting(key, "toggle", if (g.key == "resumeSame") "Continue Watching: same stream" else g.label, g.description, "", emptyList(), gestureOn[g.key] == true)
        }
        key == "look.theme" -> Setting(key, "select", "Theme",
            if (veraPremium) "Stremio Premium's colours, for this profile on this phone. Stremio's own apps keep their own theme." else "Stremio Premium's themes. This account doesn't have Premium.",
            "", if (veraPremium) VeraLook.THEMES.map { it.id to it.name } else listOf(VeraLook.VERA.id to VeraLook.VERA.name), veraTheme.id)
        key == "look.accent" -> Setting(key, "select", "Accent colour",
            "Used for badges, switches, progress bars and highlights. Home's poster follows the featured title on Home.",
            "", VeraLook.ACCENT_CHOICES.map { it.first to it.second }, veraAccentKey)
        key == "look.posterColour" -> Setting(key, "select", "Poster colour",
            "What tints the background around Home's billboard card: the poster's colour (on Home or every screen), your accent colour, or Off.",
            "", VeraLook.POSTER_COLOURS.map { it.first to it.second }, veraPosterColour)
        key == "look.bar" -> Setting(key, "select", "Tab bar opacity", "How see-through the floating tab bar is.", "", VeraLook.BAR_OPACITIES.map { it.first to it.second }, veraBar)
        key == "look.posterLabels" -> Setting(key, "toggle", "Poster titles & years", "Show the title and release year under posters across Home, Search, Library, and More Like This.", "", emptyList(), veraPosterLabels)
        key == "look.rating" -> Setting(key, "select", "Rating buttons",
            "After watching, show thumbs beside the play button (Separate) or inside it (Combined).",
            "", listOf(false to "Separate", true to "Combined"), combinedRating)
        key == "look.startScreen" -> Setting(key, "select", "Video loading screen",
            "What shows while a stream starts: blurred title backdrop and tungsten beam (Cinema backdrop), classic animated Lumi (Lumi), a star landing above Lumi (Lumi flare), or Lumi hopping and sending her star round a loop and back (Lumi spiral).",
            "", VeraLook.START_SCREEN_STYLES.map { it.first to it.second }, startScreenStyle)
        key == "go.lumiCustomise" -> Setting(key, "link", "Customise Lumi",
            "Choose Lumi’s size, colours, face and accessories for launch, Little Lumi and the Lumi loading screens.",
            "", emptyList(), null)
        key == "look.appIcon" -> Setting(key, "select", "App logo",
            "Change Vera's home screen icon on this phone. Your launcher may take a moment to update, and you may need to re-pin any home screen shortcut.",
            "", VeraAppIcon.OPTIONS.map { it.id to it.label }, appIcon)
        key == "look.searchAi" -> Setting(key, "toggle", "Addons' AI lists in Search", "Also ask AI search lists your addons have (such as AIOMetadata's AI Search). They can take 20 seconds or more.", "", emptyList(), veraSearchAi)
        key == "go.customise" -> Setting(key, "link", "Customise Home", "Order and hide Home's rows.", "", emptyList(), null)
        key == "look.librarySelect" -> Setting(key, "select", "Selecting titles", "Where ✕, the count and Confirm show while you pick titles.", "", VeraLook.LIBRARY_SELECT.map { it.first to it.second }, librarySelect)
        key == "look.libraryAddTo" -> Setting(key, "select", "Add to category", "How it shows when you hold a poster.", "", VeraLook.LIBRARY_ADD_TO.map { it.first to it.second }, libraryAddTo)
        key == "go.libraryCategories" -> Setting(key, "link", "Edit categories", "Order, rename and delete Library's categories.", "", emptyList(), libraryCatNames)
        key == "viewer.adultContent" -> adultOn?.takeUnless { me?.kids == true }?.let { on ->
            Setting(key, "toggle", "Include adult (18+)",
                "Show adult titles in Browse, Search, Moods and recommendations for this viewer on this phone. Other titles still filter streams marked as adult.",
                "", emptyList(), on)
        }
        key == "go.forgetSpeeds" -> Setting(key, "link", "Forget learned speeds", "Start fresh: learn each network again from your next videos", "", emptyList(), null)
        key == "go.forgetFails" -> Setting(key, "link", "Forget failed stream kinds", "Play again the kinds of stream this phone couldn't decode", "", emptyList(), null)
        key == "go.gestureGuide" -> Setting(key, "link", "Show the gestures guide",
            if (guideSeen) "Seen on this phone: tap to see it with the next video" else "It shows with the next video", "", emptyList(), !guideSeen)
        key == "go.syncServer" -> Setting(key, "link", "Sync server",
            "Use the built-in default, enter your own https:// self-hosted sync server, or turn Cloud sync off for local-only use.",
            "", emptyList(), null)
        key == "go.syncVault" -> Setting(key, "link", "Encrypted API-key sync", "Use the same recovery key on each device. Keep a safe copy; Cloudflare never receives it.", "", emptyList(), vaultConfigured)
        key == "go.server" -> Setting(key, "link", "Streaming server",
            (stremioValue("streamingServerUrl") as? String)?.ifBlank { null }?.let {
                "$it · " + when {
                    serverUp -> "connected"
                    serverLoading -> "checking…"
                    else -> "not answering"
                }
            } ?: "Not set",
            "", emptyList(), null)
        key == "st.audioLanguage" -> Setting(key, "select", "Audio language", "Played first when a video has several.", "", LANGUAGES, stremioValue("audioLanguage"))
        key == "st.subtitlesLanguage" -> Setting(key, "select", "Subtitle language", "The language subtitles start in.", "", listOf<Pair<Any?, String>>(null to "None") + LANGUAGES, stremioValue("subtitlesLanguage"))
        key == "st.secondaryAudioLanguage" -> Setting(key, "select", "Second audio language", "Played when a video doesn't have the first.", "", listOf<Pair<Any?, String>>(null to "None") + LANGUAGES, stremioValue("secondaryAudioLanguage"))
        key == "st.secondarySubtitlesLanguage" -> Setting(key, "select", "Second subtitle language", "Subtitles start in this one when there are none in the first.", "", listOf<Pair<Any?, String>>(null to "None") + LANGUAGES, stremioValue("secondarySubtitlesLanguage"))
        key == "st.subtitlesSize" -> Setting(key, "select", "Size", "How big subtitles are. The player's own Size (S to XL) scales this.", "", listOf(75L, 100L, 125L, 150L, 175L, 200L, 250L).map { it to "$it%" }, stremioNumber("subtitlesSize", 100))
        key == "st.subtitlesBold" -> Setting(key, "toggle", "Bold", "", "", emptyList(), stremioValue("subtitlesBold") == true)
        key == "st.subtitlesTextColor" -> colour(key, "Text colour", COLOURS.dropLast(1), stremioValue("subtitlesTextColor") as? String)
        key == "st.subtitlesBackgroundColor" -> colour(key, "Background", COLOURS, stremioValue("subtitlesBackgroundColor") as? String)
        key == "st.subtitlesOutlineColor" -> colour(key, "Outline", COLOURS, stremioValue("subtitlesOutlineColor") as? String, outline = true)
        else -> null
    }

    fun pick(s: Setting, v: Any?) {
        when {
            s.key == "playIn" -> stremio.setPlayInOtherApp(v == true)
            s.key == "look.theme" -> (v as? String)?.let { id ->
                VeraLook.choose(id)
                // (a Stremio theme is that profile's in Stremio too; Vera's black is Vera's alone)
                if (id != VeraLook.VERA.id) stremio.updateSettings(JSONObject().put("interfaceTheme", id))
            }
            s.key == "look.accent" -> (v as? String)?.let { stremio.veraSetAccent(it) }
            s.key == "look.bar" -> (v as? Float)?.let { VeraLook.setBarOpacity(it) }
            s.key == "look.posterColour" -> (v as? String)?.let { VeraLook.setPosterColour(it) }
            s.key == "look.posterLabels" -> VeraLook.setPosterLabels(v == true)
            s.key == "look.rating" -> VeraLook.setCombinedRating(v == true)
            s.key == "look.startScreen" -> (v as? String)?.let { VeraLook.setStartScreenStyle(it) }
            s.key == "look.appIcon" -> (v as? String)?.let { id ->
                if (id != appIcon && !VeraAppIcon.choose(context, id)) {
                    VeraNotice.say(context, "Couldn't change the app logo.")
                }
            }
            s.key == "look.searchAi" -> VeraLook.setSearchAi(v == true)
            s.key == "look.libraryAddTo" -> (v as? String)?.let { VeraLook.setLibraryAddTo(it) }
            s.key == "look.librarySelect" -> (v as? String)?.let { VeraLook.setLibrarySelect(it) }
            s.key == "viewer.adultContent" -> viewer?.let { who ->
                if (adultSaving || adultOn == null || me?.kids == true) return
                adultSaving = true
                val on = v == true
                val was = adultOn
                adultOn = on
                // (Home's saved rows were made with the old choice too: gone even if the app closes before the answer)
                stremio.veraForgetHomeRows()
                scope.launch {
                    val state = try {
                        stremio.veraCallForViewer(who, "phone.veraAdultContent", on) as? JSONObject
                    } catch (e: kotlinx.coroutines.CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        null
                    }
                    adultSaving = false
                    if (stremio.viewer.value?.id != who) return@launch
                    if (state != null) com.notdxbi.dxbi.tv.phone.ui.search.VeraFirstSeen.moods(who, state)
                    val adult = state?.optJSONObject("adultContent")
                    val now = adult?.takeIf { it.optBoolean("available") }?.optBoolean("on")
                    // (Search's kept grids were made with the old choice)
                    com.notdxbi.dxbi.tv.phone.ui.search.SearchGridKept.clear()
                    if (now != on) {
                        adultOn = if (adult == null) was else now
                        VeraNotice.say(context, "Couldn't change Include adult (18+). Try again.")
                    }
                }
            }
            s.key.startsWith("gesture.") -> {
                VeraGestures.set(context, s.key.removePrefix("gesture."), v == true)
                gestureOn = VeraGestures.state(context)
            }
            s.key.startsWith("st.") -> setStremio(s.key.removePrefix("st."), v)
            else -> saveDx(s, v)
        }
    }

    fun open(s: Setting) {
        when (s.key) {
            "go.customise" -> onCustomiseHome()
            "go.libraryCategories" -> onLibraryCategories()
            "go.forgetSpeeds" -> {
                VeraNetSpeed.forget(context)
                netBudget = null
                VeraNotice.say(context, "Learned speeds forgotten")
            }
            "go.forgetFails" -> scope.launch {
                val result = runCatching { stremio.veraCall("phone.veraForgetPlayFails") as? JSONObject }.getOrNull()
                val skipped = result?.optInt("skipped", 0) ?: 0
                val text = when {
                    result == null -> "Couldn't reach Vera's page: try again"
                    skipped == 1 -> "Forgotten: Play will try 1 skipped kind again"
                    skipped > 1 -> "Forgotten: Play will try $skipped skipped kinds again"
                    else -> "Forgotten: no kind of stream was being skipped"
                }
                VeraNotice.say(context, text)
            }
            "go.gestureGuide" -> { VeraGestures.guideAgain(context); guideSeen = false }
            "go.syncServer" -> {
                sheet = s.key
                syncServerError = ""
                syncServerDraft = syncServerStored
                syncServerEdited = false
                syncServerLoading = true
                val seq = syncServerLoadSeq.incrementAndGet()
                scope.launch {
                    try {
                        val result = stremio.veraCall("phone.veraSyncServer", "show") as? JSONObject
                        if (syncServerLoadSeq.get() != seq) return@launch
                        if (result != null) {
                            syncServerStored = result.optString("stored").orEmpty()
                            syncServerBuiltIn = result.optString("builtIn").orEmpty()
                            syncServerActive = result.optString("active").orEmpty()
                            syncServerFull = result.optString("full")
                            if (!syncServerEdited) syncServerDraft = syncServerStored
                        }
                    } finally {
                        if (syncServerLoadSeq.get() == seq) syncServerLoading = false
                    }
                }
            }
            "go.syncVault" -> {
                sheet = s.key
                vaultError = ""
                vaultNote = ""
                vaultKey = ""
                vaultAccount = ""
                vaultEdited = false
                vaultLoading = true
                val seq = vaultLoadSeq.incrementAndGet()
                scope.launch {
                    try {
                        val result = stremio.veraCall("phone.veraSyncVault", "show") as? JSONObject
                        if (vaultLoadSeq.get() != seq) return@launch
                        if (!vaultEdited) vaultKey = result?.optString("key").orEmpty()
                        vaultAccount = result?.optString("account").orEmpty()
                        vaultError = result?.optString("error").orEmpty()
                    } finally {
                        if (vaultLoadSeq.get() == seq) vaultLoading = false
                    }
                }
            }
            else -> sheet = s.key
        }
    }

    val loaded = list
    val byKey = loaded.orEmpty().associateBy { it.key }
    fun hasKey(key: String): Boolean = byKey[key]?.let {
        !(it.value as? String).isNullOrBlank() || it.sharedBy.isNotBlank()
    } == true
    val placed = SECTIONS.flatMap { it.keys }.toSet()
    // (anything dx.bi adds later that has no place here yet)
    val more = loaded.orEmpty().filter { it.key !in placed }
    val sections = SECTIONS + if (more.isNotEmpty()) listOf(Section("More", VeraUiIcons.Tune, "Everything else", Group(null, more.map { it.key }))) else emptyList()
    fun settingOf(key: String): Setting? = own(key) ?: byKey[key]
    // (why a setting can't be changed yet: the one it needs is off)
    fun blocked(key: String): String? = NEEDS[key]?.let { (other, why) -> if (byKey[other]?.value == false) why else null }
        ?: when {
            key in NEEDS_OPENROUTER && (byKey["veraOpenRouterKey"]?.value as? String).isNullOrBlank() -> "Needs an OpenRouter key"
            key == "veraAiBillboard" && !hasKey("tmdbKey") -> "Needs a TMDB key"
            else -> null
        }

    @Composable
    fun SettingLine(s: Setting, top: Boolean) {
        val status = when (s.key) {
            "go.server" -> if (!(stremioValue("streamingServerUrl") as? String).isNullOrBlank()) when {
                serverUp -> "Connected" to true
                serverLoading -> "Checking…" to false
                else -> "Offline" to false
            } else null
            "go.lumiCustomise" -> lumiAppearance.summaryLabel() to !lumiAppearance.isDefault
            "go.syncServer" -> when {
                syncServerStored.equals("off", ignoreCase = true) || byKey["profileSync"]?.value == false -> "Off" to false
                syncServerFull.isNotEmpty() -> "Full" to false
                syncServerStored.isNotEmpty() -> "Custom" to true
                syncServerActive.isNotEmpty() -> "Default" to true
                else -> "Local only" to false
            }
            else -> null
        }
        val note = aiStatusLineOf(s) ?: if (s.key == "veraMaxRate" || s.key == "veraAdaptiveRate") veraLimitNote(
            s.key,
            manual = ((byKey["veraMaxRate"]?.value as? String)?.toDoubleOrNull() ?: (byKey["veraMaxRate"]?.value as? Number)?.toDouble() ?: 0.0),
            adaptiveOn = byKey["veraAdaptiveRate"]?.value != false,
            budget = netBudget,
        ) else null
        SettingRow(s, top, blocked(s.key), status = status, note = note,
            onPick = { v -> VeraHaptics.tick(view); pick(s, v) },
            onOpen = { open(s) },
            onInfo = { sheet = s.key })
    }

    @Composable
    fun SettingLines(keys: List<String>) {
        val shown = keys.mapNotNull { settingOf(it) }
        if (shown.isEmpty()) return
        SettingsGroup { shown.forEachIndexed { i, s -> SettingLine(s, i == 0) } }
    }

    val calm = VeraCalm.current()

    Column(Modifier.fillMaxSize().then(with(calmFade) { Modifier.calmFade() }).then(VeraLook.ground()).windowInsetsPadding(WindowInsets.safeDrawing)) {
        // (the same title bar, and so the same Back, as every other pushed page: ScreenTitle)
        ScreenTitle(section ?: "Settings", onBack = goBack)
        if (lockState != false) {
            if (lockState == null) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Dx.Accent) }
            } else {
                PinDialog(
                    "Settings need the parental PIN.",
                    error = gatePinWrong,
                    onCancel = { gatePinWrong = null; onBack() },
                ) { pin ->
                    gatePinWrong = null
                    scope.launch {
                        val r = stremio.veraUnlock(pin)
                        if (r?.optBoolean("ok") == true) lockState = false
                        else gatePinWrong = veraPinLockoutMessage(r) ?: "That isn't the parental PIN."
                    }
                }
            }
            return@Column
        }
        if (loaded == null) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Dx.Accent) }
            return@Column
        }
        val opened = sections.firstOrNull { it.name == section }
        AnimatedContent(
            targetState = opened?.name,
            transitionSpec = {
                if (calm) {
                    // (calmFade's fade is over them; it needs them without a clip)
                    EnterTransition.None togetherWith ExitTransition.None using SizeTransform(clip = false)
                } else {
                    val forward = targetState != null && initialState == null
                    veraStepIn(forward) togetherWith veraStepOut(forward)
                }
            },
            label = "settingsSection",
            modifier = Modifier.weight(1f),
        ) { target ->
            val active = sections.firstOrNull { it.name == target }
            if (active == null) {
                val sectionChips = mapOf(
                    "Streams" to listOfNotNull("Server".takeIf { serverUp }),
                    "AI & API keys" to listOfNotNull(
                        "TMDB".takeIf { hasKey("tmdbKey") },
                        "TVDB".takeIf { hasKey("tvdbKey") },
                        "MDBList".takeIf { hasKey("mdblistKey") },
                        "OpenRouter".takeIf { hasKey("veraOpenRouterKey") },
                        "Key sync".takeIf { vaultConfigured },
                    ),
                )
                val words = query.trim().lowercase().split(SETTINGS_WS_RE).filter { it.isNotEmpty() }
                // (each section's settings whose name, line, explanation or choices have every word typed)
                val found = if (words.isEmpty()) emptyList() else sections.mapNotNull { sec ->
                    val hits = sec.groups.flatMap { g ->
                        g.keys.mapNotNull { settingOf(it) }.filter { s ->
                            val hay = listOf(s.label, nameOf(s), summary(s), longText(s), sec.name, g.name.orEmpty(), s.options.joinToString(" ") { it.second }).joinToString(" ").lowercase()
                            words.all { it in hay }
                        }
                    }
                    if (hits.isEmpty()) null else sec to hits
                }
                LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = VeraSpace.xxxl)) {
                    item(key = "search") { SettingsSearch(query) { query = it } }
                    if (words.isEmpty()) {
                        INDEX_GROUPS.forEachIndexed { n, (title, names) ->
                            val group = names.mapNotNull { name -> sections.firstOrNull { it.name == name } }
                            if (group.isNotEmpty()) item(key = "group$n") {
                                GroupHeading(title, first = n == 0)
                                SettingsGroup { group.forEachIndexed { i, sec -> SectionRow(sec, i == 0, sectionChips[sec.name].orEmpty()) { show(sec.name) } } }
                            }
                        }
                    } else if (found.isEmpty()) {
                        item(key = "none") {
                            Text("No settings match “${query.trim()}”", color = Dx.Muted, style = LineStyle, textAlign = TextAlign.Center,
                                modifier = Modifier.fillMaxWidth().padding(horizontal = Gutter, vertical = VeraSpace.xxxl))
                        }
                    } else {
                        found.forEachIndexed { n, (sec, hits) ->
                            item(key = "found:" + sec.name) {
                                GroupHeading(sec.name, first = n == 0)
                                SettingLines(hits.map { it.key })
                            }
                        }
                    }
                }
            } else {
                val cfg = LocalConfiguration.current
                val portraitSubtitles = active.name == "Subtitles & audio" && cfg.screenWidthDp <= cfg.screenHeightDp
                val subSize = stremioNumber("subtitlesSize", 100)
                val subBold = stremioValue("subtitlesBold") == true
                val subText = stremioValue("subtitlesTextColor") as? String
                val subBg = stremioValue("subtitlesBackgroundColor") as? String
                val subOutline = stremioValue("subtitlesOutlineColor") as? String
                Column(Modifier.fillMaxSize()) {
                    if (portraitSubtitles) {
                        VeraSubtitlePreview(subSize, subBold, subText, subBg, subOutline)
                        HorizontalDivider(color = VeraTokens.Hairline)
                    }
                    LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(bottom = VeraSpace.xxxl)) {
                        val visibleGroups = active.groups.filter { g ->
                            g.keys.any { settingOf(it) != null } || (g.name == SUBTITLE_STYLE && !portraitSubtitles)
                        }
                        visibleGroups.forEachIndexed { n, g ->
                            item(key = g.name ?: "top$n") {
                                if (g.name != null) GroupHeading(g.name, first = n == 0) else Spacer(Modifier.height(VeraSpace.xs))
                                if (g.name == SUBTITLE_STYLE && !portraitSubtitles) {
                                    VeraSubtitlePreview(subSize, subBold, subText, subBg, subOutline)
                                    Spacer(Modifier.height(VeraSpace.md))
                                }
                                if ("look.theme" in g.keys) {
                                    settingOf("look.theme")?.let { s ->
                                        VeraThemeSwatchGrid(
                                            setting = s,
                                            activeThemeId = veraTheme.id,
                                            premium = veraPremium,
                                            onSelect = { id -> pick(s, id) },
                                        )
                                        Spacer(Modifier.height(VeraSpace.sm))
                                    }
                                    SettingLines(g.keys.filter { it != "look.theme" })
                                } else {
                                    SettingLines(g.keys)
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // The sheet a row opens: a choice's list, a typed value's box, a switch's whole explanation, the
    // streaming server, the key sync
    val current = sheet?.let { settingOf(it) }
    // (a setting that went away, e.g. dx.bi's list changing under it: its sheet closes)
    LaunchedEffect(sheet, current == null) { if (sheet != null && current == null) sheet = null }
    if (current != null) {
        val open = current
        val close = { sheet = null }
        when {
            open.key == "go.lumiCustomise" -> LumiCustomizerSheet(
                appearance = lumiAppearance,
                onChange = { VeraLook.setLumiAppearance(it) },
                onDismiss = close,
            )
            open.key == "go.server" -> {
                LaunchedEffect(open.key) { stremio.reloadStreamingServer() }
                ServerSheet(
                    now = (stremioValue("streamingServerUrl") as? String).orEmpty(),
                    state = serverState,
                    onRetry = { stremio.reloadStreamingServer() },
                    onDismiss = close,
                ) { url -> setStremio("streamingServerUrl", url.trim()); sheet = null }
            }
            open.key == "go.syncServer" -> SyncServerSheet(
                url = syncServerDraft,
                onUrl = { syncServerDraft = it; syncServerEdited = true; syncServerError = "" },
                stored = syncServerStored,
                builtIn = syncServerBuiltIn,
                active = syncServerActive,
                error = syncServerError.ifEmpty { syncServerFull },
                busy = syncServerBusy,
                loading = syncServerLoading,
                onDismiss = { if (!syncServerBusy) sheet = null },
                onReset = {
                    syncServerBusy = true
                    syncServerError = ""
                    scope.launch {
                        val result = stremio.veraCall("phone.veraSyncServer", "reset") as? JSONObject
                        syncServerBusy = false
                        if (result?.optBoolean("saved") == true) {
                            syncServerStored = result.optString("stored").orEmpty()
                            syncServerActive = result.optString("active").orEmpty()
                            syncServerDraft = syncServerStored
                            sheet = null
                        } else syncServerError = result?.optString("error").orEmpty().ifEmpty { "Could not update sync server." }
                    }
                },
                onSave = { nextUrl ->
                    syncServerBusy = true
                    syncServerError = ""
                    scope.launch {
                        val result = stremio.veraCall("phone.veraSyncServer", "save", nextUrl) as? JSONObject
                        syncServerBusy = false
                        if (result?.optBoolean("saved") == true) {
                            syncServerStored = result.optString("stored").orEmpty()
                            syncServerActive = result.optString("active").orEmpty()
                            syncServerDraft = syncServerStored
                            sheet = null
                        } else syncServerError = result?.optString("error").orEmpty().ifEmpty { "Could not save sync server." }
                    }
                },
            )
            open.key == "go.syncVault" -> VaultSheet(
                vaultKey, { vaultKey = it; vaultEdited = true }, vaultError, vaultBusy, vaultLoading,
                onDismiss = { if (!vaultBusy) sheet = null },
                onCreate = {
                    if (vaultBusy || vaultLoading) return@VaultSheet
                    vaultBusy = true
                    vaultError = ""
                    scope.launch {
                        try {
                            val result = stremio.veraCall("phone.veraSyncVault", "generate", "", vaultAccount) as? JSONObject
                            vaultKey = result?.optString("key").orEmpty()
                            vaultEdited = vaultKey.isNotEmpty()
                            vaultError = result?.optString("error").orEmpty()
                        } finally {
                            vaultBusy = false
                        }
                    }
                },
                onSave = {
                    if (vaultBusy || vaultLoading) return@VaultSheet
                    vaultBusy = true
                    scope.launch {
                        try {
                            val result = stremio.veraCall("phone.veraSyncVault", "save", vaultKey.trim(), vaultAccount) as? JSONObject
                            if (result?.optBoolean("saved") == true) {
                                vaultConfigured = true
                                VeraSettingsMemory.vaultConfigured = true
                                sheet = null
                            } else vaultError = result?.optString("error").orEmpty().ifEmpty { "Sync did not answer. Try again." }
                        } finally {
                            vaultBusy = false
                        }
                    }
                },
                // (the sheet stays open, with the new key in it to copy)
                onStartOver = {
                    if (vaultBusy || vaultLoading) return@VaultSheet
                    vaultBusy = true
                    vaultError = ""
                    vaultNote = ""
                    scope.launch {
                        try {
                            val result = stremio.veraCall("phone.veraSyncVault", "startOver", "", vaultAccount) as? JSONObject
                            if (result?.optBoolean("saved") == true) {
                                vaultKey = result.optString("key")
                                vaultEdited = true
                                vaultConfigured = true
                                VeraSettingsMemory.vaultConfigured = true
                                vaultNote = "New recovery key in use. Save a copy of it, then enter it on your other devices."
                            } else vaultError = result?.optString("error").orEmpty().ifEmpty { "Sync did not answer. Try again." }
                        } finally {
                            vaultBusy = false
                        }
                    }
                },
                note = vaultNote,
            )
            open.type == "select" && open.key != "look.appIcon" && open.options.size > 12 -> VeraLanguagePickerSheet(open, onDismiss = close) { v -> pick(open, v); sheet = null }
            open.type == "select" -> ChoiceSheet(open, onDismiss = close) { v -> pick(open, v); sheet = null }
            open.type == "toggle" -> InfoSheet(open, blocked(open.key), onDismiss = close) { VeraHaptics.tick(view); pick(open, it) }
            open.type == "input" -> TextSheet(open, onDismiss = close) { text -> saveDx(open, text.trim()); sheet = null }
            // (a link opens its page, not a sheet)
            else -> LaunchedEffect(open.key) { sheet = null }
        }
    }
}
