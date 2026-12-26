package com.notdxbi.dxbi.tv.phone

import android.content.Context
import com.notdxbi.dxbi.tv.DevicePlatform
import com.notdxbi.dxbi.tv.PlayTarget
import com.notdxbi.dxbi.tv.PlaybackBus
import com.notdxbi.dxbi.tv.diagnostics.VeraHostMoveNotice
import com.notdxbi.dxbi.tv.phone.net.AddonBundle
import com.notdxbi.dxbi.tv.phone.net.RulesSnapshot
import com.notdxbi.dxbi.tv.phone.net.VeraAddonClient
import com.notdxbi.dxbi.tv.phone.net.VeraMoreLikeEngine
import com.notdxbi.dxbi.tv.phone.net.VeraNet
import com.notdxbi.dxbi.tv.phone.net.veraNet
import com.notdxbi.dxbi.tv.phone.net.VeraPluginSettings
import com.notdxbi.dxbi.tv.phone.net.veraPluginSettings
import com.notdxbi.dxbi.tv.phone.net.VeraTmdbClient
import com.notdxbi.dxbi.tv.phone.net.parseAddonBundle
import com.notdxbi.dxbi.tv.phone.net.sanitizeAddonName
import com.notdxbi.dxbi.tv.phone.net.titleState
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.delay
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/** Vera: "Sign In" or "Continue without an account" when Stremio's page hasn't confirmed no one is signed in yet */
internal const val VERA_GUEST_UNCONFIRMED = "Stremio hasn't finished signing out yet. Try again in a moment."

/**
 * Stremio as the phone app's screens see it: what to show (kept current, and remembered between
 * launches so the app opens on the last Home it showed) and what they can do. All of it through [Engine].
 */
class Stremio(
    context: Context,
    val engine: Engine,
    private val scope: CoroutineScope,
    private val registerUiCleanups: ((SessionCleanupRegistry) -> Unit)? = null,
) {

    private val app = context.applicationContext

    private val cache = context.getSharedPreferences("phone-cache", Context.MODE_PRIVATE)
    private val boardLive = AtomicBoolean(false)
    private val continueLive = AtomicBoolean(false)
    private val billboardLive = AtomicBoolean(false)
    private val airingLive = AtomicBoolean(false)
    private val layoutLive = AtomicBoolean(false)

    private val session = ViewerSession(scope)
    private val veraSwitchLock get() = session.switchLock

    // (kept across restarts: VeraSignOut.kt)
    private val veraSignOut = VeraSignOut(
        scope,
        engine.ready,
        heldBefore = cache.getBoolean("signingOut", false),
        askPage = { ask("signOut") },
        confirmed = {
            // (whatever the page still sent of the account meanwhile goes too)
            veraClearAccountState(signingOut = true)
            cache.edit().remove("signingOut").apply()
        },
    )

    // The last of each, from this launch or the one before (ctx stays sync so veraStartAccount/veraAccountWatch never misfire;
    // large Home JSON blobs hydrate off the main thread guarded by liveArrived flags).
    private fun remembered(field: String, liveFlag: AtomicBoolean? = null): MutableStateFlow<JSONObject?> {
        val saved = if (field == "ctx") {
            val raw = takePreloadedCtx() ?: cache.getString(field, null)
            if (veraSignOut.waiting) JSONObject().put("signedIn", false)
            else raw?.let { runCatching { JSONObject(it) }.getOrNull() }
        } else null
        val flow = MutableStateFlow(saved)
        val take = take@{ live: JSONObject ->
            if (field == "ctx" && !veraSignOut.takes(live.optBoolean("signedIn"))) return@take
            liveFlag?.set(true)
            flow.value = live
            val ed = cache.edit()
            if (field == "ctx") ed.putString(field, scrubForDisk(field, live).toString())
            else {
                // (Stremio on another profile than the phone's viewer, as after a switch that landed late: these are
                // that profile's rows, never saved as this viewer's. Home then follows the profile Stremio is on)
                val pageViewer = ctxState.value?.optString("veraViewer").orEmpty()
                val who = viewer.value?.id
                if (pageViewer.isNotEmpty() && who != null && pageViewer != who) veraFollowStremio()
                else {
                    ed.putString(field, scrubForDisk(field, live).toString())
                    who?.let { veraCacheViewer = it; ed.putString("x.cacheViewer", it) }
                }
            }
            ed.apply()
        }
        if (field != "ctx") session.registerFieldHandler(field, take)
        scope.launch {
            engine.state(field).collect { live ->
                if (live == null) return@collect
                if (field != "ctx") session.onFieldUpdate(field, live)
                else take(live)
            }
        }
        return flow
    }

    private val net = veraNet(app)
    private val addonBundle: StateFlow<AddonBundle?> = engine.addons
        .map(::parseAddonBundle)
        .stateIn(scope, SharingStarted.Eagerly, parseAddonBundle(engine.addons.value))
    /** The viewer's limits and hidden titles, once the page has sent them (Home's rows on screen: VeraHomeQuiet.kt) */
    val veraRules: StateFlow<RulesSnapshot?> get() = rulesSnapshot
    private val rulesSnapshot: StateFlow<RulesSnapshot?> = engine.rules
        .map { RulesSnapshot.fromJson(it) }
        .stateIn(scope, SharingStarted.Eagerly, RulesSnapshot.fromJson(engine.rules.value))
    private val catalogPipeline = CatalogAgePipeline(
        applyRowFilter = net.addons::applyRowFilter,
        resolveBatch = net.ageLookup::resolveBatch,
        currentRules = { rulesSnapshot.value },
        currentViewerId = { viewer.value?.id },
        knownAge = net.ageLookup::known,
        knownGenres = net.ageLookup::knownGenres,
        ageVersion = { net.ageLookup.version.get() },
    )
    private val homePolicy = catalogPipeline.HomeBoardPolicy()
    private val searchPolicy = catalogPipeline.SearchPolicy()
    @Volatile private var boardJob: Job? = null

    private val ctxState = remembered("ctx")
    private val boardState = MutableStateFlow<JSONObject?>(null)
    private val continueState = remembered("continue_watching_preview", continueLive)

    val ready: StateFlow<Boolean> = engine.ready
    val account: StateFlow<Account?> = ctxState.map(Account::from).stateIn(scope, SharingStarted.Eagerly, Account.from(ctxState.value))
    // Vera: Stremio Premium's themes: this phone's last look at once, then what Stremio says (VeraLook.kt)
    @Suppress("unused") private val veraLook = run {
        com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.init(app)
        scope.launch {
            ctxState.collect { c ->
                if (c == null || !c.optBoolean("signedIn")) return@collect
                val s = c.optJSONObject("settings")
                com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.fromStremio(c.optBoolean("premium"), s?.takeIf { !it.isNull("interfaceTheme") }?.optString("interfaceTheme"), c.optString("veraViewer"))
            }
        }
    }
    val continueWatching: StateFlow<List<Continue>> = continueState.map { Continue.list(it).orEmpty() }.stateIn(scope, SharingStarted.Eagerly, Continue.list(continueState.value).orEmpty())

    // dx.bi's own Home pieces, asked for from the plugin and remembered the same way
    companion object {
        /** Where the page waits, out of sight: a screen Stremio has nothing on */
        private const val PARKED = "#/dxbi"
        /** Series merge (REV 205): how long opening a split series waits to learn it's one, before opening it as is */
        internal const val SPLIT_REDIRECT_WAIT_MS = 2_500L
        /** Vera: a title page's rating lookup: tries per title in [META_AGE_WINDOW_MS], and the pause before each retry */
        internal const val META_AGE_TRIES = AgeRetryPolicy.META_AGE_TRIES
        internal const val META_AGE_WINDOW_MS = AgeRetryPolicy.META_AGE_WINDOW_MS
        internal fun metaAgePause(tries: Int): Long = AgeRetryPolicy.pauseMs(tries)
        @Volatile private var preloadedCtx: String? = null
        @Volatile private var preloadedStartup: String? = null
        // (true once a Stremio has read the saved ctx: a warm-up that finishes later read it before that, and
        // the cache may have changed since, so it's never kept for the next MainActivity. REV 105 review)
        @Volatile private var preloadClosed = false
        private val preloadLock = Any()

        internal fun warmStartup(context: Context) {
            val app = context.applicationContext
            val p = app.getSharedPreferences("phone-cache", Context.MODE_PRIVATE)
            if (preloadClosed) return
            val ctx = p.getString("ctx", null)
            val f = java.io.File(app.filesDir, "vera-startup-profiles.json")
            val startup = if (f.isFile) runCatching { f.readText() }.getOrNull() else null
            synchronized(preloadLock) {
                if (preloadClosed) return
                if (preloadedCtx == null) preloadedCtx = ctx
                if (preloadedStartup == null) preloadedStartup = startup
            }
        }

        private fun takePreloadedCtx(): String? = synchronized(preloadLock) {
            preloadClosed = true
            preloadedCtx.also { preloadedCtx = null }
        }

        /**
         * Strips sensitive/ephemeral fields before persisting `phone-cache` SharedPreferences
         * (mirroring iOS `forDisk()`), while leaving live in-memory JSON untouched.
         */
        internal fun scrubForDisk(field: String, live: JSONObject): JSONObject {
            val copy = JSONObject(live.toString())
            when (field) {
                "ctx" -> copy.remove("addons")
                "board" -> copy.optJSONArray("catalogs")?.let { catalogs ->
                    for (i in 0 until catalogs.length()) {
                        catalogs.optJSONObject(i)?.remove("discover")
                    }
                }
                "continue_watching_preview" -> copy.optJSONArray("items")?.let { items ->
                    for (i in 0 until items.length()) {
                        items.optJSONObject(i)?.remove("play")
                    }
                }
            }
            return copy
        }

        /**
         * Resolves effective playback target; kids profiles never route to external players (falling
         * back to built-in) and refuse download targets (`null`).
         */
        internal fun resolvePlaybackDestination(
            target: PlayTarget,
            isKids: Boolean,
            torrent: Boolean,
            castConnected: Boolean,
            playInOtherApp: Boolean,
        ): PlayTarget? {
            if (isKids && target == PlayTarget.Download) return null
            if (isKids && target == PlayTarget.External) return PlayTarget.Player
            return when {
                target != PlayTarget.Player -> target
                !torrent && castConnected -> PlayTarget.Cast
                playInOtherApp && !isKids -> PlayTarget.External
                else -> target
            }
        }

        /**
         * This download goes to the downloads straight from the list, and not through the page's player route: a torrent
         * needs no player, and while something plays, here or on a TV, that route would replace its record.
         */
        internal fun downloadsBeside(target: PlayTarget, torrent: Boolean, playerOpen: Boolean, casting: Boolean) =
            target == PlayTarget.Download && (torrent || playerOpen || casting)
    }

    private fun saved(key: String) = cache.getString(key, null)?.let { runCatching { JSONArray(it) }.getOrNull() }
    val billboard = MutableStateFlow<List<Title>>(emptyList())
    data class VeraMoodRow(val id: String, val name: String, val line: String, val light: String, val filter: JSONObject, val items: List<Title>)
    val forYou = MutableStateFlow<Pair<String, ListRow?>?>(null)
    val veraFresh = MutableStateFlow<Pair<String, ListRow?>?>(null)
    val veraMoodRows = MutableStateFlow<Pair<String, List<VeraMoodRow>>?>(null)
    // Vera: For you, New for you and the mood rows as they were last shown to a viewer: Home opens with them, and the
    // new ones replace them. {"who": viewer id, "limits": VeraHomeLimits, "row": the page's answer}; a kids profile's
    // are never kept.
    private val homeLimits = VeraHomeLimits()
    /** Goes up when the profile's limits changed: Home takes its rows whole, whatever is on screen */
    val veraHomeTurn = MutableStateFlow(0)
    /** Rows were made before the profile's limits were known, so they couldn't be saved: asked again once they are */
    private var homeRowsUnsaved = false
    private fun saveHomeRow(key: String, who: String, row: Any?) {
        if (viewer.value?.id != who) return
        val limits = homeLimits.now(who)
        homeRowsUnsaved = homeRowsUnsaved || limits == null
        if (row == null || limits == null || limits == VeraHomeLimits.KIDS || viewer.value?.kids == true) cache.edit().remove(key).apply()
        else cache.edit().putString(key, JSONObject().put("who", who).put("limits", limits).put("row", row).toString()).apply()
    }
    private fun savedHomeRow(key: String, who: String?): JSONObject? =
        cache.getString(key, null)?.let { runCatching { JSONObject(it) }.getOrNull() }
            ?.takeIf { who != null && it.optString("who") == who && it.optString("limits").isNotEmpty() }
    /** For you, New for you and the moods asked for again, under the limits known now */
    private fun veraAskHomeRows() {
        val who = viewer.value?.id ?: return
        if (veraBrowsingStarted) session.launchForViewer { refreshMoodRows(); veraForYouAndAfter(who) }
    }
    /** A profile was deleted: the title pages saved for it go. Everyone's do, and are saved again as they're opened. */
    suspend fun veraForgetPages() = withContext(Dispatchers.IO) { net.metaKeep?.clear() }
    /** The rows saved for next time, gone from the phone */
    fun veraForgetHomeRows() = cache.edit().remove("x.forYou").remove("x.fresh").remove("x.moods").apply()
    /** [v]'s limits as known now: rows made under others leave Home and the phone. True when they did. */
    private fun veraSeeHomeLimits(v: Viewer?): Boolean {
        val now = VeraHomeLimits.of(v?.kids == true, rulesSnapshot.value?.takeIf { it.viewerId == v?.id })
        if (v == null || now == null) return false
        if (!homeLimits.seen(v.id, now)) {
            if (!homeRowsUnsaved || viewer.value?.id != v.id) return false
            homeRowsUnsaved = false
            if (now != VeraHomeLimits.KIDS) veraAskHomeRows()
            return false
        }
        homeRowsUnsaved = false
        forYou.value = null
        veraFresh.value = null
        veraMoodRows.value = null
        veraForgetHomeRows()
        veraHomeTurn.update { it + 1 }
        return true
    }
    private fun listRowFrom(o: JSONObject?): ListRow? =
        o?.optJSONArray("items").objects().takeIf { it.isNotEmpty() }?.let { items -> ListRow(o!!.optString("name"), items.map(Title::from)) }
    private fun moodRowsFrom(rows: JSONArray?): List<VeraMoodRow> = rows.objects().mapNotNull { r ->
        val items = r.optJSONArray("items").objects().map(Title::from)
        val filter = r.optJSONObject("filter") ?: return@mapNotNull null
        if (items.isEmpty()) null else VeraMoodRow(r.optString("id"), r.optString("name"), r.optString("line"), r.optString("light"), filter, items)
    }
    @Volatile private var moodRowsJob: Job? = null
    fun refreshMoodRows() {
        moodRowsJob?.cancel()
        moodRowsJob = session.launchForViewer {
            val who = viewer.value?.id ?: return@launchForViewer
            val asking = homeLimits.Asking(who)
            if (veraMoodRows.value?.first != who) veraMoodRows.value = null
            for (pass in 0 until 6) {
                val said = asking.ask { veraCallForViewer(who, "phone.veraMoodRows") }
                if (viewer.value?.id != who || said == null) return@launchForViewer
                val answer = said.value as? JSONObject
                if (answer == null) { if (pass < 2) { delay(2000); continue } else break }
                val rows = answer.optJSONArray("rows") ?: JSONArray()
                val list = moodRowsFrom(rows)
                val partial = answer.optBoolean("partial")
                // (an answer still being built doesn't take away the rows shown: the last one does)
                veraMoodRows.value = who to (if (partial && pass < 5) veraMoodRowsSoFar(veraMoodRows.value?.second.orEmpty(), list) else list)
                if (!partial) { saveHomeRow("x.moods", who, rows); break }
                if (pass < 5) delay(2500)
            }
        }
    }
    val airing = MutableStateFlow<List<Airing>>(emptyList())
    val layout = MutableStateFlow(HomeLayout.NONE)
    val viewers = MutableStateFlow<List<Viewer>>(emptyList())
    val viewer = MutableStateFlow<Viewer?>(null)
    // Vera: the last profiles this device showed, for the account signed in then ("Who's watching?"
    // opens with them at once; the engine's own replace them once it has started). Another account's
    // are never shown: they're dropped when it signs out or another signs in.
    private val veraStartupFile = java.io.File(context.filesDir, "vera-startup-profiles.json")
    private fun veraAccountKey(a: Account?): String = a?.accountKey.orEmpty()
    // (the account the saved profiles were checked against: the account watch below starts from it)
    private val veraStartAccountState = AccountWatchState.from(account.value)
    private val veraStartAccount = veraStartAccountState.key
    // Vera (REV 148): the page's address moved (Track B, MainActivity.STREMIO_HOST) and a WebView keeps sign-ins per
    // address, so an account signed in before the update is signed out once. The sign-in screen says why until the
    // next sign-in (or "Continue without an account", or a sign-out). Decided from the account cached at start,
    // before the account watch below drops it, and kept across restarts (VeraHostMove).
    val veraSignInAgain = MutableStateFlow(VeraHostMoveNotice.atStart(cache, veraStartAccount.isNotEmpty()))
    private fun veraSignInSettled() {
        if (!veraSignInAgain.value) return
        veraSignInAgain.value = false
        VeraHostMoveNotice.settle(cache)
    }
    val veraStartupProfiles = MutableStateFlow<JSONObject?>(
        runCatching { JSONObject(preloadedStartup?.also { preloadedStartup = null } ?: veraStartupFile.readText()) }.getOrNull()
            ?.takeIf { saved -> veraStartupMatchesAccount(saved.optString("_account"), account.value) }
    )
    // (true once the engine's own profiles are in: only they decide whether the picker is needed)
    val veraStartupFresh = MutableStateFlow(false)
    val veraStartupProblem = MutableStateFlow(false)
    // (past "Who's watching?": the viewer is confirmed)
    val veraBrowsing = MutableStateFlow(false)
    private var veraBrowsingStarted by veraBrowsing::value
    // (Home loads once per engine start, after the page is parked: the start it was loaded for)
    private var veraParkedStart = 0
    private var veraHomeStart = 0
    // (one more each time the account changes: profiles asked for before it are the last account's.
    // Changed, checked and published under veraLock, so an answer can't slip in between.)
    private val veraLock = Any()
    private fun veraForgetProfiles() = synchronized(veraLock) {
        session.accountGeneration.incrementAndGet()
        veraStartupProfiles.value = null
        veraStartupFresh.value = false
    }
    @Volatile private var veraLastAccount = veraStartAccountState
    private val veraAccountWatch = scope.launch {
        account.collect { a ->
            val prev = veraLastAccount
            val (transition, next) = classifyAccountTransition(prev, a, fromGuest = veraFromGuest)
            when (transition) {
                AccountTransition.NoChange -> {
                    veraLastAccount = next
                }
                AccountTransition.UpgradeKey -> {
                    veraLastAccount = next
                    DevicePlatform.noteAccount(app, next.key)
                }
                AccountTransition.SignedOut -> {
                    veraClearAccountState(signingOut = true)
                    preloadedCtx = null
                    preloadedStartup = null
                    withContext(Dispatchers.IO) { runCatching { veraStartupFile.delete() } }
                    veraLastAccount = AccountWatchState()
                }
                AccountTransition.SignedIn, AccountTransition.SwitchedAccount -> {
                    veraSignInSettled()
                    // (a guest signing in: their state goes as another account's would)
                    val fromGuest = veraFromGuest
                    veraFromGuest = false
                    if (fromGuest) cache.edit().putBoolean("guest", false).apply()
                    val switchingAccounts = transition == AccountTransition.SwitchedAccount
                    veraLastAccount = next
                    if (switchingAccounts) {
                        veraClearAccountState(signingOut = false)
                        DevicePlatform.noteAccount(app, next.key)
                        ctxState.value?.takeIf { it.optBoolean("signedIn") }?.let { c ->
                            val s = c.optJSONObject("settings")
                            com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.fromStremio(
                                c.optBoolean("premium"),
                                s?.takeIf { !it.isNull("interfaceTheme") }?.optString("interfaceTheme"),
                                c.optString("veraViewer"),
                            )
                        }
                    } else {
                        veraForgetProfiles()
                    }
                    preloadedCtx = null
                    preloadedStartup = null
                    withContext(Dispatchers.IO) { runCatching { veraStartupFile.delete() } }
                    // (and this account's are asked for: one asked for before the change was dropped)
                    if (engine.ready.value) {
                        veraLoadStartup()
                        if (switchingAccounts && veraBrowsingStarted) { loadHome(); refreshExtras() }
                    }
                }
            }
        }
    }

    /** Home's catalog rows, in the viewer's order */
    val rows: StateFlow<List<Row>> = combine(boardState, layout) { board, layout -> layout.arrange(Row.list(board).orEmpty()) }
        .stateIn(scope, SharingStarted.Eagerly, layout.value.arrange(Row.list(boardState.value).orEmpty()))

    /** Every catalog Home could show, before the viewer's order and hiding (for Customise Home) */
    val allRows: StateFlow<List<Row>> = boardState.map { Row.list(it).orEmpty() }.stateIn(scope, SharingStarted.Eagerly, Row.list(boardState.value).orEmpty())

    /** Stremio's own settings (ctx.profile.settings): languages, subtitles, streaming server… */
    val profileSettings: StateFlow<JSONObject> = ctxState.map { it?.optJSONObject("settings") ?: JSONObject() }
        .stateIn(scope, SharingStarted.Eagerly, ctxState.value?.optJSONObject("settings") ?: JSONObject())

    val installedAddons: StateFlow<List<Addon>> = engine.state("installed_addons").map { it?.optJSONArray("items").objects().map(Addon::from) }
        .map { it.orEmpty() }.stateIn(scope, SharingStarted.Eagerly, emptyList())
    val remoteAddons: StateFlow<JSONObject?> = engine.state("remote_addons")
    val streamingServer: StateFlow<JSONObject?> = engine.state("streaming_server")

    // Vera (P5-3): cached (type, id) set of non-removed library titles per viewer for native fast-path Details inLibrary
    private val veraLibraryIds = MutableStateFlow<Pair<String, Set<Pair<String, String>>>?>(null)
    @Volatile private var veraLibraryIdsJob: Job? = null

    private fun refreshLibraryIds(who: String?, delayMs: Long = 0L) {
        if (who.isNullOrEmpty()) return
        veraLibraryIdsJob?.cancel()
        veraLibraryIdsJob = session.launchForViewer {
            if (delayMs > 0L) delay(delayMs)
            for (attempt in 0 until 8) {
                if (viewer.value?.id != who) return@launchForViewer
                val r = dx("phone.veraLibrarySearch", "", true, veraViewer = who) as? JSONObject ?: return@launchForViewer
                if (viewer.value?.id != who) return@launchForViewer
                val forOther = r.optString("viewer").let { it.isNotEmpty() && it != who }
                if (forOther || r.optBoolean("loading")) {
                    if (attempt < 7) delay(1500)
                    continue
                }
                val ids = HashSet<Pair<String, String>>()
                for (item in r.optJSONArray("items").objects()) {
                    val type = item.optString("type")
                    val id = item.optString("id")
                    if (type.isNotEmpty() && id.isNotEmpty()) ids.add(type to id)
                }
                if (viewer.value?.id == who) veraLibraryIds.value = who to ids
                return@launchForViewer
            }
        }
    }

    private val nativeMetaState = MutableStateFlow<NativeMetaState?>(null)
    private val openTarget = MutableStateFlow<OpenTarget?>(null)
    /** The open title (type to id) when its page is the one saved last time and the newer answer failed: asked again */
    val veraStale = MutableStateFlow<Pair<String, String>?>(null)
    private val metaAgeTick = MutableStateFlow(0)
    @Volatile private var metaJob: Job? = null
    private val detailsAgeRetry = DetailsAgeRetryController()
    // (the page's ratings handed to net.ageLookup: veraSeedAges)
    @Volatile private var veraAgesSeeded = false
    val details: StateFlow<Details?> = combine(
        engine.state("meta_details"),
        nativeMetaState,
        rulesSnapshot,
        openTarget,
        viewer,
    ) { coreJson, nativeMeta, rules, target, v ->
        Tuple5(coreJson, nativeMeta, rules, target, v?.id)
    }.combine(combine(continueWatching, veraLibraryIds, metaAgeTick) { c, l, _ -> c to l }) { metaInputs, userLists ->
        mergeDetails(
            coreJson = metaInputs.a,
            nativeMeta = metaInputs.b,
            rules = metaInputs.c,
            target = metaInputs.d,
            activeViewerId = metaInputs.e,
            continueList = userLists.first,
            libraryIds = userLists.second,
            knownAge = net.ageLookup::known,
            knownGenres = net.ageLookup::knownGenres,
        )
    }.stateIn(scope, SharingStarted.Eagerly, null)

    private data class Tuple5<A, B, C, D, E>(val a: A, val b: B, val c: C, val d: D, val e: E)

    private val searchRequest get() = searchPolicy.requestFlow
    @Volatile private var searchJob: Job? = null

    val search = kotlinx.coroutines.flow.combine(searchPolicy.requestFlow, searchPolicy.stateFlow) { request, state ->
        if (request != null && state?.optString("request") == request.id) request.key to Row.list(state).orEmpty()
        else null
    }.stateIn(scope, SharingStarted.Eagerly, null)

    private fun continueSignature(now: JSONObject): String = buildString {
        val items = now.optJSONArray("items") ?: return@buildString
        for (i in 0 until items.length()) {
            val o = items.optJSONObject(i) ?: continue
            if (i > 0) append('|')
            append(o.optString("type")).append(':').append(o.optString("id")).append(':').append(o.optString("videoId"))
        }
    }

    @Volatile private var veraSyncedJob: Job? = null
    @Volatile private var veraSyncedList = false

    /** A synced For you list (forYou:<viewer>) or moods (veraMoods:<viewer>) for the profile on screen: its rows asked again. */
    private fun veraOnSynced(keys: List<String>) {
        if (!veraBrowsingStarted) return
        val who = viewer.value?.id ?: return
        val list = "forYou:$who" in keys
        val moods = "veraMoods:$who" in keys
        if (!list && !moods) return
        // (a list waiting to be asked for stays asked for when moods come right after it)
        val wantList = list || (veraSyncedJob?.isActive == true && veraSyncedList)
        veraSyncedJob?.cancel()
        veraSyncedList = wantList
        veraSyncedJob = session.launchForViewer {
            delay(500)
            if (viewer.value?.id != who) return@launchForViewer
            veraSyncedList = false
            // (For you's list is followed by New for you and the mood rows)
            if (wantList) veraForYouAndAfter(who) else refreshMoodRows()
        }
    }

    @Volatile private var libraryChangeJob: Job? = null

    private fun refreshOnLibraryChange() {
        if (!veraBrowsingStarted) return
        libraryChangeJob?.cancel()
        libraryChangeJob = session.launchForViewer {
            delay(1500)
            val who = viewer.value?.id ?: return@launchForViewer
            refreshLibraryIds(who)
            (dx("phone.airing", veraViewer = who) as? JSONArray)?.let {
                if (viewer.value?.id != who) return@launchForViewer
                airingLive.set(true)
                airing.value = it.objects().map(Airing::from)
                cache.edit().putString("x.airing", it.toString()).putString("x.cacheViewer", who).apply()
            }
            // (the plugin answers null while it builds the list for a new seed: asked again, as refreshExtras does)
            veraForYouAndAfter(who)
        }
    }

    /**
     * Because you watched for [who], asked again while the plugin is still building it (null), then New for you,
     * the mood rows and the billboard's upgrade, which follow it (also when it never came). False: another viewer,
     * or other limits (they're asked again then).
     */
    private suspend fun veraForYouAndAfter(who: String): Boolean {
        val asking = homeLimits.Asking(who)
        var answer: Any? = null
        for (pass in 0 until 36) {
            val said = asking.ask { veraCallForViewer(who, "phone.forYou") }
            if (viewer.value?.id != who || said == null) return false
            answer = said.value
            if (answer is JSONObject) break
            delay(1500)
        }
        if (answer is JSONObject) {
            val row = listRowFrom(answer)
            forYou.value = who to row
            saveHomeRow("x.forYou", who, answer.takeIf { row != null })
        }
        val saidFresh = asking.ask { veraCallForViewer(who, "phone.veraNewForYou") }
        if (viewer.value?.id != who || saidFresh == null) return false
        val fresh = saidFresh.value as? JSONObject
        // (no answer isn't an empty one: the row shown stays)
        if (fresh != null || veraFresh.value?.first != who) {
            val row = listRowFrom(fresh)
            veraFresh.value = who to row
            saveHomeRow("x.fresh", who, fresh?.takeIf { row != null })
        }
        refreshMoodRows()
        veraUpgradeBillboard(who)
        return true
    }

    init {
        registerDefaultSessionCleanups()
        if (veraSignOut.waiting) veraSignOut.finish()
        // Hydrate large cached Home JSON blobs off the main thread unless live state or viewer switch already arrived
        session.launchForViewer(Dispatchers.IO) {
            val hasCacheViewer = cache.getString("x.cacheViewer", null) != null
            val b = if (hasCacheViewer) cache.getString("board", null)?.let { runCatching { JSONObject(it) }.getOrNull() } else null
            val c = if (hasCacheViewer) cache.getString("continue_watching_preview", null)?.let { runCatching { JSONObject(it) }.getOrNull() } else null
            val a = if (hasCacheViewer) saved("x.airing").objects().map(Airing::from) else emptyList()
            val l = if (hasCacheViewer) cache.getString("x.layout", null)?.let { runCatching { HomeLayout.from(JSONObject(it)) }.getOrNull() } else null
            val rowsWho = cache.getString("x.cacheViewer", null)
            val rowsSaved = listOf("x.forYou", "x.fresh", "x.moods").map { savedHomeRow(it, rowsWho) }
            // (made under one set of limits: the rows go together when those change)
            val rowsLimits = rowsSaved.firstNotNullOfOrNull { it?.optString("limits") }
            val (fSaved, nSaved, mSaved) = rowsSaved.map { it?.takeIf { s -> s.optString("limits") == rowsLimits }?.opt("row") }
            val f = listRowFrom(fSaved as? JSONObject)
            val n = listRowFrom(nSaved as? JSONObject)
            val m = moodRowsFrom(mSaved as? JSONArray)
            val hasBillboardViewer = cache.getString("x.billboardViewer", null) != null
            val bb = if (hasBillboardViewer) saved("x.billboard").objects().map(Title::from) else emptyList()
            withContext(Dispatchers.Main.immediate) {
                ensureActive()
                if (b != null && !boardLive.get() && !session.switching) boardState.value = b
                if (c != null && !continueLive.get() && !session.switching) continueState.value = c
                if (hasCacheViewer) {
                    if (a.isNotEmpty() && !airingLive.get() && !session.switching) airing.value = a
                    if (l != null && !layoutLive.get() && !session.switching) layout.value = l
                }
                // (Home shows them only to the viewer they're saved for, with the limits they were made under)
                if (rowsWho != null && rowsLimits != null && !session.switching) {
                    if (homeLimits.take(rowsWho, rowsLimits)) {
                        if (f != null && forYou.value == null) forYou.value = rowsWho to f
                        if (n != null && veraFresh.value == null) veraFresh.value = rowsWho to n
                        if (m.isNotEmpty() && veraMoodRows.value == null) veraMoodRows.value = rowsWho to m
                    } else if (homeLimits.now(rowsWho) != null) veraForgetHomeRows()
                }
                if (hasBillboardViewer && !billboardLive.get() && !session.switching) {
                    if (bb.isNotEmpty()) billboard.value = bb
                    veraBillboardReady.value = bb.isNotEmpty()
                }
                veraSavedHome.complete(rowsWho)
            }
        }
        // Vera: a profile made a kids one, or 18+ switched: For you, New for you and the moods are asked for again
        scope.launch {
            kotlinx.coroutines.flow.combine(rulesSnapshot, viewer) { _, v -> v }.collect { v ->
                if (veraSeeHomeLimits(v)) veraAskHomeRows()
            }
        }
        // Vera: the ratings the page found before REV 106 moved the lookup here, once the page has sent
        // its rules (it's settled), and again after an account change cleared the lookup's memory
        scope.launch {
            rulesSnapshot.collect { rules -> if (rules != null && !veraAgesSeeded) veraSeedAges() }
        }
        scope.launch {
            kotlinx.coroutines.flow.combine(openTarget, nativeMetaState, rulesSnapshot, viewer, metaAgeTick) { target, nativeMeta, rules, v, _ ->
                Triple(target, nativeMeta, rules to v?.id)
            }.collect { (target, nativeMeta, rulesAndViewer) ->
                val (rules, activeViewerId) = rulesAndViewer
                if (activeViewerId.isNullOrEmpty() || rules == null || rules.viewerId != activeViewerId) return@collect
                val curType = target?.type ?: return@collect
                val curId = target.id
                val metaJson = nativeMeta?.takeIf { it.type == curType && it.id == curId }?.result?.metaJson
                val genres = net.ageLookup.knownGenres(curType, curId) ?: extractMetaGenres(metaJson)
                val state = titleState(rules, activeViewerId, curType, curId, net.ageLookup.known(curType, curId), genres)
                if (state.block == "pending") ensureMetaAge(curType, curId, genres)
            }
        }
        scope.launch {
            rulesSnapshot.collect { rules ->
                if (rules == null || session.switching) return@collect
                homePolicy.onRulesChanged(
                    rules = rules,
                    isSwitching = { session.switching },
                    fallbackScope = session.viewerScope,
                    onEmit = ::publishBoard,
                    onPersist = ::persistBoard,
                )
                searchPolicy.onRulesChanged(
                    rules = rules,
                    isSwitching = { session.switching },
                    resolveScope = session.viewerScope,
                )
            }
        }
        scope.launch {
            engine.events.collect { (ev, _) ->
                if (ev == "ProfileSwitched" || ev == "UserAuthenticated") {
                    val req = searchRequest.value
                    val curViewer = viewer.value?.id
                    if (req != null && curViewer != null && req.viewerId == curViewer) {
                        startSearch(req.query, curViewer, req)
                    }
                }
            }
        }
        // Every time the page (re)starts: Home's rows, then dx.bi's pieces
        scope.launch {
            engine.ready.collect { up ->
                if (!up) return@collect
                // The page itself waits on an empty screen: its own Home (billboard, rows, posters) would
                // keep working away out of sight. First, so leaving its Home doesn't unload ours.
                ask("go", JSONObject().put("hash", PARKED))
                // (a sign-out still on its way first, so nothing more of that account is loaded)
                if (veraSignOut.waiting) veraSignOut.finish().join()
                veraParked()
                veraLoadStartup()
                veraLoadHome()
            }
        }
        // The viewer's addons changing (installed or removed here, before their new list came; another device; the
        // starter addons; Order & backup): Home's rows are asked again. Not the first list, an identical one, or
        // another viewer's (a switch loads Home itself). REV 105 review F2
        scope.launch {
            var last: Pair<String, List<String>>? = null
            addonBundle.collect { b ->
                if (b == null || !b.settled) return@collect
                if (viewer.value?.id == b.viewer) veraPreloadFrom(b.addons)
                val now = b.viewer to b.addons.map { a -> a.transportUrl + "|" + a.catalogs.joinToString(",") { "${it.type}/${it.id}" } }
                val was = last
                last = now
                if (was == null || was == now || was.first != now.first) return@collect
                if (!veraBrowsingStarted || session.switching || viewer.value?.id != b.viewer) return@collect
                loadHome()
            }
        }
        // Vera (REV 120): what the app timed, to the page's problem log
        scope.launch {
            while (true) {
                delay(30_000)
                engine.veraTimings()
            }
        }
        // Stremio's own word that its profile switched, when the phone didn't ask (or no longer waits): Home follows
        scope.launch {
            engine.events.filter { it.first == "ProfileSwitched" }.collect { veraFollowStremio() }
        }
        // Vera (REV 117): the profile's For you list or moods came from another device or app through Vera's sync
        scope.launch {
            engine.events.filter { it.first == "VeraSynced" }.collect { (_, args) -> veraOnSynced(args?.optJSONArray("keys").strings()) }
        }
        // Vera (P5-3): refresh cached library IDs whenever Stremio updates the library or switches profiles
        scope.launch {
            engine.events.filter { (ev, _) ->
                ev == "LibraryItemsPushedToStorage" || ev == "LibraryItemsPulledFromAPI" || ev == "ProfileSwitched"
            }.collect {
                if (veraBrowsingStarted) refreshLibraryIds(viewer.value?.id, delayMs = 300)
            }
        }
        // The library changing (watched something, added to My List, another device) changes library-dependent rows;
        // progress-only ticks on the same (id, videoId) items don't cancel/refetch Home extras.
        scope.launch {
            var last: String? = null
            continueState.collect { now ->
                if (now == null) { last = null; return@collect }
                val sig = continueSignature(now)
                if (last != null && sig != last && engine.ready.value) refreshOnLibraryChange()
                last = sig
            }
        }
    }

    private suspend fun ask(op: String, args: JSONObject = JSONObject(), timeoutMs: Long = 20_000): Any? = try {
        engine.call(op, args, timeoutMs)
    } catch (e: Exception) {
        // (a bridge timeout is a failed reply; a canceled caller must stop)
        currentCoroutineContext().ensureActive()
        android.util.Log.w("dxbi", "engine $op failed: ${e.message}")
        null
    }

    private suspend fun dx(method: String, vararg args: Any?, veraViewer: String? = null): Any? {
        // Vera: a call made while the engine is still starting waits for it (the picker opens before it)
        if (!engine.ready.value && withTimeoutOrNull(30_000) { engine.ready.first { it } } == null) {
            com.notdxbi.dxbi.tv.diagnostics.VeraOpTimes.note("waiting", method, 30_000) // (REV 120)
            return null
        }
        if (veraViewer != null && viewer.value?.id != veraViewer) return null
        val res = ask("dx", JSONObject().put("method", method).put("args", JSONArray(args.toList())).put("viewer", veraViewer), timeoutMs = when (method) {
            "phone.veraSyncVault" -> 90_000
            "phone.veraChooseViewer" -> 40_000
            // Includes a brief wait for another device's share lock and the request to release it.
            "phone.veraShareStep", "phone.veraShareDisconnect" -> 150_000
            // Code creation / approval encrypts and may wait on a lock.
            "phone.veraShareCode", "phone.veraShareApprove" -> 210_000
            "phone.veraShareSync" -> 240_000
            // (the addons of setups from others come off too, one setup at a time)
            "phone.veraDeleteData" -> if (args.firstOrNull() == "delete") 300_000 else 20_000
            "phone.veraShareState", "phone.veraSharePeek", "phone.veraShareClaim", "phone.veraShareClaimState" -> 90_000
            "phone.veraShareOptions" -> 120_000
            // (what the party watches is looked for up to 25 s: findStream)
            "phone.billboard", "phone.veraUpgradeBillboard", "phone.party.rejoin" -> 35_000
            else -> 20_000
        })
        if (res is JSONObject) {
            when (method) {
                "phone.veraHide" -> {
                    val titleType = args.getOrNull(0)?.toString().orEmpty()
                    val titleId = args.getOrNull(1)?.toString().orEmpty()
                    val who = veraViewer ?: viewer.value?.id
                    if (titleId.isNotEmpty()) com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchMemory.onTitleHidden(who, titleType, titleId, res.optBoolean("hidden"))
                }
                "phone.veraSearchWatched" -> if (res.optBoolean("direct")) {
                    val row = args.getOrNull(0) as? JSONObject
                    val titleType = row?.optString("type").orEmpty()
                    val titleId = row?.optString("id").orEmpty()
                    val watched = args.getOrNull(1) as? Boolean
                    val who = (args.getOrNull(2) as? String)?.ifEmpty { null } ?: veraViewer ?: viewer.value?.id
                    if (titleId.isNotEmpty() && watched != null) com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchMemory.onTitleWatched(who, titleType, titleId, watched)
                }
            }
        }
        return res
    }

    /**
     * While a screen waits for the page's addon list and rules, asks for them again after 5 s and then every 15 s
     * (REV 106 review: cleared on an account change and never sent again, Home, Search and Discover waited for good).
     * Home's and Search's waits still log "slow" as they did.
     */
    private suspend fun <T> veraAwaitSideChannels(wait: suspend () -> T): T {
        return awaitSideChannels(resend = { engine.resendSideChannels() }, wait = wait)
    }

    // Vera (REV 120): for the problem log's timings
    // (a clock that stops while the phone sleeps, as delays and requests do)
    private fun veraNow() = android.os.SystemClock.uptimeMillis()
    private fun veraSince(startedMs: Long) = veraNow() - startedMs

    private fun publishBoard(out: JSONObject) {
        boardLive.set(true)
        boardState.value = out
    }

    private fun persistBoard(expectedViewer: String, out: JSONObject, gen: Long) {
        session.launchForViewer(Dispatchers.IO) {
            if (homePolicy.gen.get() == gen && !session.switching) {
                veraCacheViewer = expectedViewer
                cache.edit().putString("board", scrubForDisk("board", out).toString()).putString("x.cacheViewer", expectedViewer).apply()
            }
        }
    }

    private fun loadHome(forceNetwork: Boolean = false) {
        val startedMs = veraNow()
        val firstRow = java.util.concurrent.atomic.AtomicBoolean(true)
        val allRows = java.util.concurrent.atomic.AtomicBoolean(true)
        val gen = homePolicy.gen.incrementAndGet()
        boardJob?.cancel()
        homePolicy.cancelAgeJob()
        boardJob = session.launchForViewer {
            var settledCounted = false
            val requestedAges = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
            val slowJob = launch {
                delay(30_000)
                if (homePolicy.gen.get() != gen) return@launch
                // (the page's log isn't there yet to be told: REV 120)
                if (com.notdxbi.dxbi.tv.diagnostics.VeraOpTimes.owner == null) com.notdxbi.dxbi.tv.diagnostics.VeraOpTimes.note("waiting", "Home rows", veraSince(startedMs))
                val rows = homePolicy.rawRows
                if (!settledCounted && rows.isEmpty()) {
                    engine.veraLog("home", "slow", JSONObject().put("seconds", 30))
                } else {
                    val stuck = rows.count { !it.answered }
                    if (stuck > 0) engine.veraLog("home", "slow", JSONObject().put("seconds", 30).put("addonCount", stuck))
                }
            }
            try {
                val (bundle, rules) = veraAwaitSideChannels {
                    kotlinx.coroutines.flow.combine(addonBundle, rulesSnapshot, viewer) { b, r, v ->
                        Triple(b, r, v)
                    }.first { (b, r, v) ->
                        v?.id != null && b != null && b.settled && r != null && b.viewer == v.id && r.viewerId == v.id
                    }
                }.let { it.first!! to it.second!! }
                if (homePolicy.gen.get() != gen) return@launchForViewer
                com.notdxbi.dxbi.tv.diagnostics.VeraOpTimes.add("Home wait for addons", veraSince(startedMs))
                // (the rows Home shows stay until each one's new answer comes, not placeholders: REV 105 review F2)
                net.addons.loadBoard(bundle.addons, forceNetwork, homePolicy.shownBoardRows(rules.viewerId, veraCacheViewer, boardState.value)) { rows ->
                    if (homePolicy.gen.get() != gen) return@loadBoard
                    homePolicy.rawRows = rows
                    homePolicy.rowsOwner = rules.viewerId
                    homePolicy.emitBoard(
                        rows = rows,
                        rules = rulesSnapshot.value ?: rules,
                        gen = gen,
                        requestedAges = requestedAges,
                        parentScope = this@launchForViewer,
                        fallbackScope = session.viewerScope,
                        isSwitching = { session.switching },
                        onEmit = ::publishBoard,
                        onPersist = ::persistBoard,
                    )
                    if (rows.any { it.answered && it.state == Load.Ready } && firstRow.getAndSet(false)) {
                        com.notdxbi.dxbi.tv.diagnostics.VeraOpTimes.add("Home first row", veraSince(startedMs))
                    }
                    if (rows.all { it.answered }) {
                        if (allRows.getAndSet(false)) {
                            com.notdxbi.dxbi.tv.diagnostics.VeraOpTimes.add("Home rows", veraSince(startedMs), failed = rows.isNotEmpty() && rows.all { it.state == Load.Err || it.keptAfterError })
                        }
                        settledCounted = true
                        slowJob.cancel()
                        if (rows.isNotEmpty() && rows.all { it.state == Load.Err || it.keptAfterError }) {
                            engine.veraLog("home", "failed", JSONObject().put("addonCount", rows.size))
                        }
                    }
                }
            } finally {
                slowJob.cancel()
            }
        }
    }

    @Volatile private var extrasJob: Job? = null
    val veraBillboardReady = MutableStateFlow(false)
    /** The Home saved last time is in place: whose it is (null: nothing saved) */
    val veraSavedHome = kotlinx.coroutines.CompletableDeferred<String?>()
    @Volatile private var veraBillboardFetchJob: Job? = null
    @Volatile private var veraBillboardFetchViewer: String? = null
    @Volatile private var veraBillboardFetching = false
    private val veraBillboardFetchGen = java.util.concurrent.atomic.AtomicLong(0L)

    // Vera: whose billboard is shown (viewer, kids flag, and hidden titles): after a change, an empty billboard
    // replaces the last one (which can hold titles this viewer mustn't see)
    @Volatile private var veraBillboardFor: String? = null
    @Volatile private var veraRulesSeen: String? = null

    private fun veraBillboardChanged(): Boolean {
        val key = viewer.value?.id + "|" + (viewer.value?.kids == true) + "|" + (rulesSnapshot.value?.adultContent == true) + "|" + veraRulesSeen
        val changed = veraBillboardFor != null && veraBillboardFor != key
        veraBillboardFor = key
        return changed
    }

    // Vera: the profiles weren't there (the engine slow to start, a bridge timeout): asked for again, or the
    // title page's Play waited for a profile that never came
    @Volatile private var veraViewersRetryJob: Job? = null
    private fun veraRetryViewers() {
        if (veraViewersRetryJob?.isActive == true) return
        veraViewersRetryJob = session.launchForViewer {
            for (wait in longArrayOf(2_000, 5_000, 15_000, 30_000, 60_000)) {
                delay(wait)
                if (!veraBrowsingStarted || viewer.value != null) return@launchForViewer
                if (dx("phone.viewers") is JSONObject) {
                    if (viewer.value == null) refreshExtras()
                    return@launchForViewer
                }
            }
        }
    }

    /** The settled addons of the viewer on screen, for what is fetched before it's asked for */
    private fun veraPreloadFrom(addons: List<com.notdxbi.dxbi.tv.phone.net.AddonDescriptor>) {
        com.notdxbi.dxbi.tv.phone.ui.detail.VeraTitlePrefetch.setAddons(addons)
        com.notdxbi.dxbi.tv.phone.net.VeraStreamsAhead.setAddons(addons)
    }

    fun refreshExtras() {
        if (!veraBrowsingStarted) return // no Home artwork or recommendations behind the startup picker
        veraBillboardUpgradeJob?.cancel()
        veraBillboardUpgradeJob = null
        veraBillboardLaterJob?.cancel()
        veraBillboardLaterJob = null
        extrasJob?.cancel()
        extrasJob = session.launchForViewer {
            val veraViewersReply = dx("phone.viewers") as? JSONObject
            if (veraViewersReply == null && viewer.value == null) veraRetryViewers()
            veraViewersReply?.let { v ->
                val list = v.optJSONArray("list").objects().map { Viewer(it.optString("id"), it.optString("name"), it.text("colour"), it.optBoolean("kids"), it.text("image"), it.text("icon")) }
                viewers.value = list
                val veraNow = list.firstOrNull { it.id == v.optString("current") } ?: list.firstOrNull()
                // (before Home hears of it: a profile now a kids one never sees the rows it had)
                veraSeeHomeLimits(veraNow)
                viewer.value = veraNow
                if (viewer.value?.id != veraBillboardViewer) { billboard.value = emptyList(); veraBillboardReady.value = false }
                com.notdxbi.dxbi.tv.phone.ui.settings.VeraMe.me.value = viewer.value // Vera: Profile tab, Home's top bar
                com.notdxbi.dxbi.tv.phone.ui.settings.VeraMe.all.value = list
                com.notdxbi.dxbi.tv.phone.ui.Dx.veraAccent(v.text("accent"), v.optBoolean("ownAccent", true), v.optString("accentKey", ""))
                com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.viewer(viewer.value?.id) // Vera: this profile's theme
            }
            val eWho = viewer.value?.id
            if (eWho != null && veraCacheViewer != null && eWho != veraCacheViewer) {
                airingLive.set(true)
                layoutLive.set(true)
                boardLive.set(true)
                continueLive.set(true)
                airing.value = emptyList()
                layout.value = HomeLayout.NONE
                boardState.value = null
                continueState.value = null
                veraLibraryIds.value = null
                veraCacheViewer = eWho
                cache.edit().remove("board").remove("continue_watching_preview").remove("x.airing").remove("x.layout").remove("x.myList").remove("x.forYou").remove("x.fresh").remove("x.moods").putString("x.cacheViewer", eWho).apply()
                // (and this viewer's rows asked for: emptied, Home stayed empty until something else changed. Not a
                // child of this job: a newer refreshExtras no longer sees the change, and wouldn't ask again)
                if (veraBrowsingStarted) session.launchForViewer { loadHome(); veraReadAgain(eWho) }
            } else if (eWho != null && veraCacheViewer == null) {
                veraCacheViewer = eWho
                cache.edit().putString("x.cacheViewer", eWho).apply()
            }
            if (eWho != null) {
                refreshLibraryIds(eWho)
                // (the addons may have come before the viewer did)
                addonBundle.value?.takeIf { it.settled && it.viewer == eWho }?.let { veraPreloadFrom(it.addons) }
            }
            val layoutGenAtStart = veraLayoutGen.get()
            launch {
                (dx("phone.layout", veraViewer = eWho) as? JSONObject)?.let {
                    if (viewer.value?.id != eWho || veraLayoutGen.get() != layoutGenAtStart || veraPendingLayoutSave != null) return@let
                    layoutLive.set(true)
                    layout.value = HomeLayout.from(it)
                    cache.edit().putString("x.layout", it.toString()).putString("x.cacheViewer", eWho).apply()
                }
            }
            launch {
                (dx("phone.airing", veraViewer = eWho) as? JSONArray)?.let {
                    if (viewer.value?.id != eWho) return@let
                    airingLive.set(true)
                    airing.value = it.objects().map(Airing::from)
                    cache.edit().putString("x.airing", it.toString()).putString("x.cacheViewer", eWho).apply()
                }
            }
            // Vera: a list still being built (just after a profile switch) comes when it's done (vera/patch.mjs section 29)
            launch {
                repeat(8) {
                    (dx("phone.veraAiringLater", veraViewer = eWho) as? JSONArray)?.let {
                        if (viewer.value?.id != eWho) return@launch
                        airingLive.set(true)
                        airing.value = it.objects().map(Airing::from)
                        cache.edit().putString("x.airing", it.toString()).putString("x.cacheViewer", eWho).apply()
                        return@launch
                    }
                }
            }
            // The billboard and Because you watched fetch from the internet: they can take a few seconds
            val bWho = viewer.value?.id
            val bChanged = veraBillboardChanged()
            if (bWho != veraBillboardViewer) {
                billboard.value = emptyList()
                veraBillboardReady.value = false
            }
            if (!veraBillboardFetching || veraBillboardFetchViewer != bWho || bChanged) {
                val myFetchGen = veraBillboardFetchGen.incrementAndGet()
                veraBillboardFetchJob?.cancel()
                veraBillboardFetchViewer = bWho
                veraBillboardFetching = true
                veraBillboardFetchJob = session.launchForViewer {
                    try {
                        var veraBbReply: JSONArray? = null
                        var veraBbDisabled = false
                        for (attempt in 0 until 5) {
                            val ans = dx("phone.billboard", veraViewer = bWho) as? JSONArray
                            if (viewer.value?.id != bWho || veraBillboardFetchGen.get() != myFetchGen) return@launchForViewer
                            if (ans != null && ans.length() > 0) {
                                veraBbReply = ans
                                break
                            }
                            val enabled = dx("phone.veraBillboardEnabled", veraViewer = bWho) as? Boolean
                            if (viewer.value?.id != bWho || veraBillboardFetchGen.get() != myFetchGen) return@launchForViewer
                            if (enabled == false) {
                                veraBbDisabled = true
                                veraBbReply = ans ?: JSONArray()
                                break
                            }
                            veraBbReply = ans
                            if (attempt < 4) delay(1500)
                        }
                        if (viewer.value?.id != bWho || veraBillboardFetchGen.get() != myFetchGen) return@launchForViewer
                        if (veraBbReply == null) {
                            veraBillboardReady.value = true
                            // (the pull-to-refresh spinner waits for this, as for an answer: REV 105 review)
                            veraBillboardSeq.value = veraBillboardSeq.value + 1
                            return@launchForViewer
                        }
                        veraBbReply.let {
                            if (viewer.value?.id != bWho || veraBillboardFetchGen.get() != myFetchGen) return@let
                if (veraBbDisabled || bChanged || (bWho != null && veraBillboardViewer != bWho) || it.length() > 0 || billboard.value.isEmpty()) {
                    val bGen = veraBillboardGen.incrementAndGet()
                    veraBillboardLaterJob?.cancel()
                    billboardLive.set(true)
                    billboard.value = it.objects().map(Title::from)
                    veraBillboardViewer = bWho
                    veraBillboardReady.value = true
                    veraBillboardSeq.value = veraBillboardSeq.value + 1
                    com.notdxbi.dxbi.tv.phone.ui.home.VeraBillboard.upcoming(it.objects().mapNotNull { o -> o.optString("veraNext").takeIf { n -> n.startsWith("https://") } })
                    cache.edit().putString("x.billboard", it.toString()).putString("x.billboardViewer", bWho).apply()
                    if (it.length() > 0) veraBillboardLaterJob = launch {
                        val who = bWho ?: viewer.value?.id
                        repeat(6) {
                            val reply = dx("phone.veraBillboardLater", veraViewer = who) as? JSONObject ?: return@launch
                            if (viewer.value?.id != who || veraBillboardGen.get() != bGen) return@launch
                            val arr = reply.optJSONArray("items")
                            if (arr != null && arr.length() > 0) {
                                val next = arr.objects().map(Title::from)
                                val had = billboard.value.filter { it.poster != null }.mapTo(HashSet()) { it.type + ":" + it.id }
                                val fresh = next.filter { it.poster != null && (it.type + ":" + it.id) !in had }
                                if (fresh.isNotEmpty()) withTimeoutOrNull(4000) {
                                    com.notdxbi.dxbi.tv.phone.ui.home.VeraBillboard.warmPosters(app, fresh)
                                }
                                if (viewer.value?.id != who || veraBillboardGen.get() != bGen) return@launch
                                billboard.value = next
                                veraBillboardViewer = who
                                veraBillboardReady.value = true
                                com.notdxbi.dxbi.tv.phone.ui.home.VeraBillboard.upcoming(arr.objects().mapNotNull { o -> o.optString("veraNext").takeIf { n -> n.startsWith("https://") } })
                                cache.edit().putString("x.billboard", arr.toString()).putString("x.billboardViewer", who).apply()
                                if (fresh.size > 2) launch {
                                    com.notdxbi.dxbi.tv.phone.ui.home.VeraBillboard.fetchUpcoming(app, fresh.drop(2).mapNotNull { it.poster })
                                }
                            }
                            if (reply.optBoolean("done")) return@launch
                        }
                    }
                } else {
                    veraBillboardReady.value = true
                    veraBillboardSeq.value = veraBillboardSeq.value + 1
                }
            }
                    } finally {
                        if (veraBillboardFetchGen.get() == myFetchGen) veraBillboardFetching = false
                    }
                }
            }
            val who = viewer.value?.id ?: return@launchForViewer
            if (forYou.value?.first != who) forYou.value = null
            if (veraFresh.value?.first != who) veraFresh.value = null
            refreshMoodRows()
            veraForYouAndAfter(who)
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Details

    private fun path(resource: String, type: String, id: String) =
        JSONObject().put("resource", resource).put("type", type).put("id", id).put("extra", JSONArray())

    @Volatile private var lastOpenKey: String = ""
    @Volatile private var lastOpenAt: Long = 0L
    // Vera: each open's turn (one asked for while the engine starts waits for it, unless a newer one came)
    private val veraOpenSeq = java.util.concurrent.atomic.AtomicLong()

    fun isCanonicalMovieId(type: String, id: String): Boolean =
        com.notdxbi.dxbi.tv.phone.isCanonicalMovieId(type, id)

    /** A title's details, and the streams for [videoId] (canonical films load streams straight away; other non-series let Core resolve defaultVideoId; series wait for an episode) */
    fun open(type: String, id: String, videoId: String? = null, refreshStreams: Boolean = false) =
        openWith(type, id, videoId, refreshStreams, streamAlias = null)

    /**
     * Series merge (REV 205): the parent episode [parentVideoId] of merged show [id] had no streams, so they're asked
     * again with the split series' own episode id; the page keeps showing the parent's episode. False when no known
     * split covers that episode.
     */
    fun openSplitStreams(type: String, id: String, parentVideoId: String): Boolean {
        // (once per opening of that episode: the split's own answer came back empty too. Picking another episode
        // and coming back opens it under the show's id again, so it may retry then)
        val splitVideo = splitStreamsRetry(openTarget.value, type, id, parentVideoId, net.seriesMerge::splitEpisodeFor) ?: return false
        openWith(type, id, splitVideo, refreshStreams = true, streamAlias = splitVideo to parentVideoId)
        return true
    }

    /**
     * Series merge (REV 205): the verdict when series [id] is a split of a longer show, known already or found within
     * [waitMs]; null: open [id] itself (not a split, or not known in time). A lookup still running after [waitMs] goes
     * on for this profile, so the next open knows. Reads addons only: nothing is written to the Stremio account.
     */
    suspend fun splitVerdictFor(id: String, waitMs: Long = SPLIT_REDIRECT_WAIT_MS): com.notdxbi.dxbi.tv.ranking.VeraSeriesMerge.Verdict? {
        val merge = net.seriesMerge
        // (the disk cache first: a verdict known from an earlier run needs no addon)
        merge.load(id)?.let { return merge.verdict(id) }
        if (merge.isParent(id)) return null
        val who = viewer.value?.id ?: return null
        val lookup = session.viewerScope.async {
            try {
                val addons = settledAddons()
                if (viewer.value?.id != who) null else merge.resolve(addons, id)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                android.util.Log.w("Vera", "series merge lookup failed for $id: ${e.message}")
                null
            }
        }
        withTimeoutOrNull(waitMs) { lookup.await() }
        return if (viewer.value?.id == who) merge.verdict(id) else null
    }

    /** The series merge store (REV 205): Search's collapse and the split-id redirect read it */
    val seriesMerge: com.notdxbi.dxbi.tv.phone.net.VeraSeriesMergeClient get() = net.seriesMerge

    /** The installed addons once they're known for the profile on screen (series merge lookups) */
    suspend fun settledAddons(): List<com.notdxbi.dxbi.tv.phone.net.AddonDescriptor> =
        kotlinx.coroutines.flow.combine(addonBundle, viewer) { b, v ->
            if (b != null && b.settled && v?.id != null && b.viewer == v.id) b else null
        }.filterNotNull().first().addons

    private fun openWith(type: String, id: String, videoId: String?, refreshStreams: Boolean, streamAlias: Pair<String, String>?) {
        val streamsFor = videoId ?: if (isCanonicalMovieId(type, id)) id else null
        val key = "$type|$id|${streamsFor.orEmpty()}"
        val now = android.os.SystemClock.elapsedRealtime()
        synchronized(this) {
            if (!refreshStreams && key == lastOpenKey && now - lastOpenAt < 1000L) return
            lastOpenKey = key
            lastOpenAt = now
        }
        val activeWho = viewer.value?.id
        if (!activeWho.isNullOrEmpty() && veraLibraryIds.value?.first != activeWho && veraLibraryIdsJob?.isActive != true && engine.ready.value) {
            refreshLibraryIds(activeWho)
        }
        val prevTarget = openTarget.value
        val sameTitle = prevTarget != null && prevTarget.type == type && prevTarget.id == id
        openTarget.value = OpenTarget(type, id, streamsFor, streamAlias)
        val stale = sameTitle && veraStale.value == type to id
        val own = nativeMetaState.value?.takeIf { it.type == type && it.id == id }?.result?.state
        if (com.notdxbi.dxbi.tv.phone.ui.detail.DetailAnswer.run { asks(sameTitle, stale, src(own)) }) {
            metaJob?.cancel()
            detailsAgeRetry.cancelActive()
            // (asked again: a failed answer for this title is dropped, so Try again on #24 reads as asking; a saved
            // page stays up)
            if (!stale) nativeMetaState.value = null
            veraStale.value = null
            metaJob = session.launchForViewer {
                val began = veraNow()
                // (seen before: the page opens with what it showed last time, and changes only if the new answer differs)
                val keep = net.metaKeep
                val keepWho = viewer.value?.id
                fun current() = viewer.value?.id == keepWho && openTarget.value?.let { it.type == type && it.id == id } == true
                val saved = if (keep != null && keepWho != null) withContext(Dispatchers.IO) { keep.get(keepWho, type, id) } else null
                if (saved != null && current()) {
                    nativeMetaState.value = NativeMetaState(type, id, com.notdxbi.dxbi.tv.phone.net.VeraAddonClient.NativeMetaResult(Load.Ready, saved, null))
                }
                // (the answer with its pictures repaired can come while the plain one is being saved: it's the last word)
                var repairedIn = false
                val saving = kotlinx.coroutines.sync.Mutex()
                fun show(res: com.notdxbi.dxbi.tv.phone.net.VeraAddonClient.NativeMetaResult) {
                    if (openTarget.value?.let { it.type == type && it.id == id } == true) nativeMetaState.value = NativeMetaState(type, id, res)
                }
                /** Kept for the next visit. False when it says what the saved page did. */
                suspend fun keepNew(res: com.notdxbi.dxbi.tv.phone.net.VeraAddonClient.NativeMetaResult, repaired: Boolean): Boolean {
                    val meta = res.metaJson
                    if (res.state != Load.Ready || meta == null) return saved == null
                    saving.lock()
                    try {
                        if (repairedIn && !repaired) return false
                        return withContext(Dispatchers.IO) {
                            val slim = com.notdxbi.dxbi.tv.phone.net.VeraMetaKeep.slim(meta)
                            val differs = saved == null || !com.notdxbi.dxbi.tv.phone.net.VeraMetaKeep.same(saved, slim)
                            if (keep != null && keepWho != null && viewer.value?.id == keepWho) keep.put(keepWho, type, id, slim)
                            differs
                        }
                    } finally {
                        saving.unlock()
                    }
                }
                val slowJob = launch { delay(10_000); com.notdxbi.dxbi.tv.diagnostics.VeraOpTimes.note("waiting", "title details", veraSince(began)) }
                val res = try {
                    val bundle = kotlinx.coroutines.flow.combine(addonBundle, viewer) { b, v ->
                        if (b != null && b.settled && v?.id != null && b.viewer == v.id) b else null
                    }.filterNotNull().first()
                    val whoAtOpen = viewer.value?.id
                    // (series merge, REV 205: a show with known splits merged into it takes its name by rule 5)
                    val mergedParent = type == "series" && net.seriesMerge.isParent(id)
                    net.addons.fetchMeta(
                        addons = bundle.addons,
                        type = type,
                        id = id,
                        mergedParent = mergedParent,
                        // (with a saved page up, the answer comes with its pictures repaired: not blank first)
                        repairAsyncScope = if (saved == null) this else null,
                        onRepaired = { repaired ->
                            if (viewer.value?.id == whoAtOpen && openTarget.value?.let { it.type == type && it.id == id } == true) {
                                repairedIn = true
                                show(repaired)
                                launch { keepNew(repaired, repaired = true) }
                            }
                        },
                    )
                } finally {
                    slowJob.cancel()
                }
                if (res.asked && !res.fromRamCache) com.notdxbi.dxbi.tv.diagnostics.VeraOpTimes.add("title details", veraSince(began), failed = res.state == Load.Err)
                if (res.asked && res.state == Load.Err) com.notdxbi.dxbi.tv.diagnostics.VeraOpTimes.note("failed", "title details", veraSince(began))
                res.metaJson?.takeIf { it.optBoolean(com.notdxbi.dxbi.tv.phone.net.VeraAddonClient.MERGED_NAME_KEY, false) }
                    ?.text("name")?.let { net.seriesMerge.noteParentName(id, it) }
                // (nothing up yet: shown before it's saved, so a repaired one always comes after it)
                if (saved == null) {
                    if (!repairedIn) show(res)
                    keepNew(res, repaired = false)
                } else if (keepNew(res, repaired = false)) show(res)
                if (saved != null && !repairedIn && res.state != Load.Ready && current()) veraStale.value = type to id
            }
        }
        val args = JSONObject()
            .put("metaPath", path("meta", type, id))
            .put("streamPath", streamsFor?.let { path("stream", type, it) } ?: JSONObject.NULL)
            .put("guessStream", streamsFor == null && type != "series")
        val turn = veraOpenSeq.incrementAndGet()
        session.launchForViewer {
            // (Vera: a title tapped before the engine is ready loads once it is, as dx() waits: it was dropped,
            // leaving only the preview, or "Finding streams…" for good; a newer open meanwhile takes over)
            val up = engine.ready.value || withTimeoutOrNull(30_000) { engine.ready.first { it } } != null
            if (up && turn != veraOpenSeq.get()) return@launchForViewer
            // (the core keeps an addon's failed answer for the same request: see retryDetails)
            if (up && stale && details.value?.let { it.metaId == id && it.state == Load.Err } == true) ask("unload", JSONObject().put("field", "meta_details"))
            val ok = up && ask("load", JSONObject().put("field", "meta_details").put("model", "MetaDetails").put("args", args)) != null
            if (!ok) synchronized(this@Stremio) {
                if (lastOpenKey == key) {
                    lastOpenKey = ""
                    lastOpenAt = 0L
                }
            }
        }
    }

    /**
     * Main quest #24 Try again (and the auto-retry when the network returns): asks both again for this title. The
     * core keeps an addon's failed answer for the same request, so a failed core page is unloaded first; [open]
     * drops Vera's own failed answer and asks again.
     */
    fun retryDetails(type: String, id: String, videoId: String?) =
        askAgain(type, id, videoId) { details.value?.let { it.metaId == id && it.state == Load.Err } == true }

    /**
     * Try again after the wait for streams ran out: always unloaded first, since the core also keeps a stream request
     * that failed or never answered, and loading the same episode again would only wait on that one.
     */
    fun retryStreams(type: String, id: String, videoId: String?) = askAgain(type, id, videoId) { true }

    private fun askAgain(type: String, id: String, videoId: String?, unload: () -> Boolean) {
        com.notdxbi.dxbi.tv.phone.net.VeraStreamsAhead.forget(id, videoId)
        session.launchForViewer {
            if (unload()) ask("unload", JSONObject().put("field", "meta_details"))
            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main.immediate) {
                open(type, id, videoId, refreshStreams = true)
            }
        }
    }

    private fun ensureMetaAge(type: String, id: String, genres: List<String>?) {
        detailsAgeRetry.ensureMetaAge(
            scope = session.viewerScope,
            type = type,
            id = id,
            genres = genres,
            isStillTarget = { openTarget.value?.let { it.type == type && it.id == id } == true },
            resolveBatch = net.ageLookup::resolveBatch,
            onResolved = { metaAgeTick.value = metaAgeTick.value + 1 },
        )
    }

    private suspend fun veraSeedAges() {
        val arr = dx("phone.veraKnownAges") as? JSONArray ?: return
        veraAgesSeeded = true
        val entries = ArrayList<Pair<String, Int>>(arr.length())
        for (i in 0 until arr.length()) {
            val e = arr.optJSONArray(i) ?: continue
            val key = e.optString(0, "")
            val age = (e.opt(1) as? Number)?.toInt() ?: continue
            if (key.isNotEmpty()) entries.add(key to age)
        }
        val taken = withContext(Dispatchers.IO) { net.ageLookup.importKnown(entries) }
        if (taken > 0) metaAgeTick.value = metaAgeTick.value + 1
    }

    fun setInList(add: Boolean) = scope.launch {
        val target = openTarget.value
        val who = viewer.value?.id
        val ok = try {
            engine.call("library", JSONObject().put("add", add))
            true
        } catch (e: Exception) {
            currentCoroutineContext().ensureActive()
            android.util.Log.w("dxbi", "engine library failed: ${e.message}")
            false
        }
        if (ok && target != null && who != null) {
            val cur = veraLibraryIds.value
            if (cur != null && cur.first == who) {
                val key = target.type to target.id
                veraLibraryIds.value = who to if (add) cur.second + key else cur.second - key
            }
        }
        refreshExtras()
    }

    fun setWatched(watched: Boolean): Job {
        val who = viewer.value?.id
        val title = details.value?.title
        return scope.launch {
            val res = ask("watched", JSONObject().put("value", watched).put("viewer", who)) as? JSONObject
            if (res?.optBoolean("ok") == true && title != null && title.id.isNotEmpty()) {
                com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchMemory.onTitleWatched(who, title.type, title.id, watched)
            }
        }
    }

    /** One video of the open title watched or not (a film: its own id); [upTo]: and the episodes before it in its season */
    fun setWatched(videoId: String, watched: Boolean, upTo: Boolean = false): Job {
        val who = viewer.value?.id
        val title = details.value?.title
        return scope.launch {
            val args = JSONObject().put("id", videoId).put("value", watched).put("upTo", upTo).put("viewer", who)
            val res = ask("videoWatched", args) as? JSONObject
            if (res?.optBoolean("ok") == true) {
                val titleId = res.optString("titleId").ifEmpty { title?.id.orEmpty().ifEmpty { if (!videoId.contains(':')) videoId else "" } }
                val titleType = res.optString("titleType").ifEmpty { title?.type.orEmpty() }
                val titleWatched = if (res.has("watched")) res.optBoolean("watched") else watched
                if (titleId.isNotEmpty()) {
                    com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchMemory.onTitleWatched(who, titleType, titleId, titleWatched)
                }
            }
        }
    }

    /**
     * Report a problem, as dx.bi does everywhere: what they typed, with dx.bi's version, the phone,
     * settings, addon names and recent errors (no passwords, keys or stream links). The report's code
     * to post in dx.bi's Discord, or what went wrong
     */
    suspend fun veraReportPreview(description: String, draftId: String = ""): JSONObject? = dx("report.preview", description, draftId) as? JSONObject

    suspend fun report(description: String, draftId: String = ""): Result<String> = runCatching {
        engine.call("dx", JSONObject().put("method", "report.send").put("args", JSONArray().put(description).put(draftId)), 30_000) as? String ?: ""
    }

    /** The open title's streams, described by dx.bi, with Just press Play's pick */
    // ([casting]: the list is for a TV, which plays fewer kinds of sound than the phone)
    suspend fun streams(immediate: Boolean = false, fromStart: Boolean = false, resuming: Boolean = false, casting: Boolean = false): StreamChoices? {
        val raw = dx("phone.streams", "meta_details", JSONObject().put("direct", immediate)
            .put("fromStart", fromStart).put("resuming", resuming)
            .put("casting", casting)
            .apply { veraStreamsAlias(openTarget.value)?.let { put("alias", it) } })
        val choices = (raw as? JSONObject)?.let(StreamChoices::from) ?: return null
        // (series merge, REV 205: streams asked with a split's episode id belong to the parent's episode on screen)
        val shown = aliasedVideoId(openTarget.value, choices.videoId)
        return if (shown != choices.videoId) choices.copy(videoId = shown) else choices
    }

    private val playbackRequest = AtomicInteger()

    /**
     * Plays one of [streams] (dx.bi keeps the next best ready in case it won't play): in dx.bi's
     * player, another app, on a Chromecast (where Play goes anyway while one is connected) or as a download
     */
    // ([veraEarly], REV 143: Just press Play started this one without waiting for slower addons, for the problem log)
    // ([onPhone]: the viewer asked for the phone while a TV is connected; [veraDecides]: they let Vera pick for the TV, the subtitles too)
    fun play(option: StreamOption, target: PlayTarget = PlayTarget.Player, veraManual: Boolean = false, fromStart: Boolean = false,
             veraEarly: Boolean = false, onPhone: Boolean = false, veraDecides: Boolean = false) = scope.launch(Dispatchers.Main.immediate) {
        val requestViewer = viewer.value?.id
        val isKids = viewer.value?.kids == true
        val destination = resolvePlaybackDestination(
            target = target,
            isKids = isKids,
            torrent = option.torrent,
            castConnected = !onPhone && DevicePlatform.castConnected(app),
            playInOtherApp = playInOtherApp.value,
        )
        if (destination == null) {
            com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice.say(app, "Downloads aren't available on a kids profile.")
            return@launch
        }
        // (before anything makes room for it: a stream the TV can't play leaves what it plays now alone)
        if (destination == PlayTarget.Cast) DevicePlatform.castRefusal(option)?.let {
            com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice.say(app, it)
            return@launch
        }
        // Vera: a player still open (the small window), or a TV, has the page's playback: a download, a cast or another app
        // mustn't go through the player route, which would replace its record (its progress, how it closed)
        val veraOpen = com.notdxbi.dxbi.tv.PlaybackBus.player?.takeIf { !it.isClosing }
        // a torrent to download: dx.bi's torrent engine fetches it, no player (or streaming server) needed
        // (Vera: and any download while something plays, picked from the addons the same way)
        if (downloadsBeside(destination, option.torrent, playerOpen = veraOpen != null, casting = DevicePlatform.casting())) {
            val answer = runCatching {
                engine.call("dx", JSONObject().put("method", "phone.downloadOption").put("viewer", requestViewer)
                    .put("args", JSONArray().put(option.index).put(option.veraWant())), 60_000) as? JSONObject
            }.getOrNull()
            currentCoroutineContext().ensureActive()
            if (requestViewer != viewer.value?.id) return@launch
            val stream = answer?.optJSONObject("stream")
            if (stream != null) DevicePlatform.addDownload(app, stream.toString())
            else DevicePlatform.downloadFailed(app, answer?.optString("error")?.ifEmpty { null } ?: "Couldn't download that one. Try again.")
            return@launch
        }
        val request = playbackRequest.incrementAndGet()
        // Save progress while the page still owns the old player route. The bridge retires it when the replacement arrives.
        if (destination == PlayTarget.Cast || destination == PlayTarget.External) veraOpen?.reportBeforeHandoff()
        // Vera: the screen between Play and the player says what's starting while its link is checked;
        // Back there calls it off
        val veraToPlayer = destination == PlayTarget.Player
        val veraToken = if (veraToPlayer) {
            val activeTitle = details.value?.title
            com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting.begin(
                what = "Starting " + option.label.ifEmpty { "the stream" },
                titleName = activeTitle?.name?.ifBlank { null },
                backdropUrl = activeTitle?.background ?: activeTitle?.poster,
            )
        } else {
            com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting.end()
            0
        }
        // (P0-A #8: a refusal or a title that couldn't be checked never plays the option's own link; no answer at all
        // plays it only for a viewer with 18+ on now. AdultSafetySpec.lean nativeLink)
        val answer = VeraPlayAnswer.read(dx("phone.play", option.index, veraManual, option.veraWant(), veraToken, veraEarly, destination.name, veraViewer = requestViewer))
        if (request != playbackRequest.get() || viewer.value?.id != requestViewer) {
            PlaybackBus.dismissCover(veraToken)
            return@launch
        }
        if (veraToPlayer && !com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting.isCurrent(veraToken)) {
            // (called off: the plugin forgets it, so it isn't kept as this title's stream when a player closes next)
            dx("phone.veraCalledOff", (answer as? VeraPlayAnswer.Link)?.link ?: option.play, veraToken)
            return@launch
        }
        val link = VeraPlayAnswer.nativeLink(veraAdultOn(requestViewer), option.play, answer)
        if (link == null) {
            PlaybackBus.dismissCover(veraToken)
            if (veraToPlayer && com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting.isCurrent(veraToken)) com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting.end()
            com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice.say(app, VeraPlayAnswer.messageOf(answer))
            return@launch
        }
        if (veraToPlayer) com.notdxbi.dxbi.tv.playback.VeraPlayTiming.linked() // (REV 104)
        // (from here on this one starts, and the TV makes room for it: Phone.preparePlayback)
        if (destination != PlayTarget.Download) DevicePlatform.saveCast()
        val launch = VeraPlayAnswer.launch(ask("play", JSONObject().put("link", link).put("fromStart", fromStart)
            .put("nextToken", veraToken).put("target", destination.name).put("viewer", requestViewer)
            .put("manual", veraManual).put("veraCastAuto", veraDecides && destination == PlayTarget.Cast)))
        if (launch == VeraPlayAnswer.Launch.Started) return@launch
        if (veraToPlayer) PlaybackBus.dismissCover(veraToken)
        if (request == playbackRequest.get() && viewer.value?.id == requestViewer) sayPlayRefusal(launch)
    }

    /**
     * Vera: opens the video at [link] once more, for a TV that asks again for what comes after it (Cast.kt's `retry`). [token]:
     * its transition, which ends when the page can't.
     */
    fun playAgain(link: String, token: Int) = scope.launch(Dispatchers.Main.immediate) {
        val who = viewer.value?.id
        val args = JSONObject().put("link", link).put("nextToken", token).put("target", PlayTarget.Cast.name).put("viewer", who)
        val launch = VeraPlayAnswer.launch(ask("play", args))
        if (launch == VeraPlayAnswer.Launch.Started) return@launch
        PlaybackBus.endTransition(token)
        if (viewer.value?.id == who) sayPlayRefusal(launch)
    }

    private fun sayPlayRefusal(launch: VeraPlayAnswer.Launch) {
        if (launch is VeraPlayAnswer.Launch.Refused) com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice.say(app, launch.message)
    }

    // Vera: which stream the phone showed, beyond its place in the list (the plugin's list can have
    // changed since: api.phone.veraFind)
    // (REV 143: with the number of the answer that listed it: the page logs a Play by that answer's pick)
    private fun StreamOption.veraWant() = JSONObject().put("play", play).put("addon", addon).put("filename", filename)
        .apply { if (veraAnswer > 0) put("answer", veraAnswer) }

    /**
     * The stream to download for one film or episode in a quality ("best", "2160", "1080", "720",
     * "small"): dx.bi picks it from the addons (checking its link is really ready), with subtitles.
     * The details for [DevicePlatform.addDownload], or why there's none.
     */
    suspend fun downloadStream(type: String, metaId: String, videoId: String, quality: String): Result<JSONObject> = runCatching {
        if (viewer.value?.kids == true) error("Downloads aren't available on a kids profile.")
        val args = JSONObject().put("method", "phone.download").put("args", JSONArray(listOf(type, metaId, videoId, quality)))
        val answer = engine.call("dx", args, 60_000) as? JSONObject ?: error("Vera didn't answer. Try again.")
        answer.optJSONObject("stream") ?: error(answer.optString("error").ifEmpty { "Couldn't find a stream to download." })
    }

    private var veraResumed: Title? = null
    private val resumeRoutes = VeraResumeRoutes()
    private val localResumeFallback = kotlinx.coroutines.flow.MutableSharedFlow<ResumeFallback>(extraBufferCapacity = 4)

    fun veraResume(c: Continue): Boolean {
        if (!DevicePlatform.castConnected(app) && DevicePlatform.playSaved(app, c.title.id, c.videoId)) return true
        if (!canResumeDirectly() || !(c.progress > 0f && c.progress < 0.9f)) return false
        val link = c.veraPlay?.takeIf { it.startsWith("#/player/") }
        if (link == null && c.videoId == null) return false
        com.notdxbi.dxbi.tv.playback.VeraPlayTiming.tap("continue")
        val token = com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting.begin(
            what = "Picking up where you left off",
            titleName = c.title.name.ifBlank { null },
            backdropUrl = c.title.background ?: c.title.poster,
        )
        // (a film's Continue Watching item has no videoId: its own id is the one the page keys its saved route and a dead
        // route's failure by, so a film's failed route is saved too and Home doesn't try it again after a restart)
        resumeDirectly(c.title, veraResumeVideoId(c.title.type, c.title.id, c.videoId), token, link)
        return true
    }

    fun canResumeDirectly(): Boolean =
        viewer.value?.id != null && !DevicePlatform.castConnected(app) && !playInOtherApp.value &&
            com.notdxbi.dxbi.tv.playback.VeraGestures.on(app, "resumeSame")

    fun justPressPlay(): Boolean {
        val raw = veraPluginPrefs.getString("dxbi", null)
        return runCatching { JSONObject(raw ?: "{}").optBoolean("quickPlay", true) }.getOrDefault(true)
    }

    /**
     * Play on a title page that can pick up the saved route directly. [VeraDetailResume.FALLBACK]: the title page
     * plays the usual way; [VeraDetailResume.SUPERSEDED]: a newer request, another viewer or Back owns the screen,
     * so nothing more is started. The saved route's lookup waits at most [VERA_DETAIL_LOOKUP_MS] (the page can hold
     * a call ~15 s while a profile switch settles, with no cover on screen yet).
     */
    suspend fun tryVeraResumeFromDetail(title: Title, videoId: String, isCurrentScreen: () -> Boolean = { true }): VeraDetailResume {
        if (!engine.ready.value) return VeraDetailResume.FALLBACK
        val starting = com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting
        var token = 0
        // (true or no answer: the cover stays for the player, the page's VeraResumeFailed, Back or its expiry)
        var launched = false
        detailResumes.incrementAndGet()
        try {
            return veraDetailResume(
                requests = playbackRequest,
                routes = resumeRoutes,
                videoId = videoId,
                viewer = { viewer.value?.id },
                canResume = ::canResumeDirectly,
                lookup = { who -> savedResumeLink(videoId, who) },
                begin = { token = starting.begin("Picking up where you left off") },
                launch = { who, link -> launchResume(title, videoId, token, who, link).also { launched = it == null || it.pageOwns } },
                onScreen = { starting.isCurrent(token) },
                isCurrentScreen = isCurrentScreen,
            )
        } finally {
            detailResumes.decrementAndGet()
            if (token != 0 && !launched && starting.isCurrent(token)) PlaybackBus.dismissCover(token)
        }
    }

    // (M5) Title pages whose Play is looking up or launching their saved route right now
    private val detailResumes = AtomicInteger()

    /**
     * Back on a title page (M5): a direct resume still looking up its saved route is called off, so its answer, arriving
     * while the page slides away, neither puts up the cover nor starts the player. Nothing else is touched when none is.
     */
    fun cancelDetailResume() {
        if (detailResumes.get() > 0) playbackRequest.incrementAndGet()
    }

    private fun resumeDirectly(title: Title, videoId: String?, token: Int, playerLink: String? = null) {
        val requestViewer = viewer.value?.id ?: run { PlaybackBus.dismissCover(token); return }
        val request = playbackRequest.incrementAndGet()
        val starting = com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting
        fun current(): Boolean = request == playbackRequest.get() && requestViewer == viewer.value?.id &&
            starting.isCurrent(token)

        scope.launch(Dispatchers.Main.immediate) {
            if (!current()) {
                if (starting.isCurrent(token)) PlaybackBus.dismissCover(token)
                return@launch
            }
            // (given up after VERA_DETAIL_LOOKUP_MS, as on the title page: the page can hold a call ~15 s while a
            // profile switch settles; no answer isn't "no record", so Stremio's own link doesn't stand in for it)
            val saved = videoId?.let { veraHomeSavedRoute { dx("phone.veraLastLink", it, veraViewer = requestViewer) } } ?: VeraSavedRoute.NONE
            if (!current()) {
                if (starting.isCurrent(token)) PlaybackBus.dismissCover(token)
                return@launch
            }
            // (a route Vera held back on purpose, failed or too old, or a lookup that never answered: never Stremio's
            // own link for it, which is usually the same dead stream; the title page finds one, and the cover stops
            // promising last time's)
            val link = resumeRoutes.choose(requestViewer, saved, playerLink)
            if (link == null && saved.holdsBack) starting.text.value = "Finding streams…"
            // (Track A: each step of a direct resume in logcat, tag VeraFlow: the title's id and fixed words, never a link)
            veraFlow("resume lookup id=${videoId ?: title.id} saved=${if (saved.link != null) "link" else if (!saved.answered) "unanswered" else if (saved.withheld) "withheld" else "none"} chosen=${if (link == null) "none" else if (link == saved.link) "saved" else "stremio"}")
            val answer = link?.let { launchResume(title, videoId, token, requestViewer, it) }
            if (link != null) veraFlow("resume answer id=${videoId ?: title.id} ${when {
                answer == null -> "unanswered"
                answer.launched -> "launched"
                answer.superseded -> "superseded"
                answer.handled -> if (answer.routeBad) "fallback routeBad" else "fallback settings"
                answer.routeBad -> "routeBad"
                else -> "refused"
            }}")
            if (!current()) {
                if (starting.isCurrent(token)) PlaybackBus.dismissCover(token)
            } else if (veraResumeFallsBack(resumeRoutes, requestViewer, videoId ?: title.id, link, answer)) {
                localResumeFallback.emit(ResumeFallback(title, token, videoId, requestViewer))
            } else if (answer?.superseded == true && starting.isCurrent(token)) {
                // (the page moved on first: nothing will take this cover down, and the route stays usable)
                PlaybackBus.dismissCover(token)
            }
        }
    }

    /** (Track A) One line of Vera's own flow in logcat (tag VeraFlow): ids and fixed words only, never a link or a name. */
    private fun veraFlow(text: String) {
        try { android.util.Log.i("VeraFlow", text.take(300)) } catch (_: Throwable) { /* JVM tests: no Android log */ }
    }

    private suspend fun savedResumeLink(videoId: String, requestViewer: String): String? =
        veraSavedRoute(dx("phone.veraLastLink", videoId, veraViewer = requestViewer)).link

    /**
     * The page's answer ([VeraResumeAnswer]): it took the route, the route can't play, or something else took over
     * first; null, no answer (timed out or the bridge failed) — it may be playing already.
     */
    private suspend fun launchResume(title: Title, videoId: String?, token: Int, requestViewer: String, link: String): VeraResumeAnswer? {
        veraResumed = title
        resumeRoutes.remember(requestViewer, videoId ?: title.id, link)
        return veraResumeAnswer(ask("veraResume", JSONObject().put("link", link).put("type", title.type)
            .put("id", title.id).put("videoId", videoId).put("nextToken", token).put("viewer", requestViewer)))
    }

    // Vera: a stream the viewer picked couldn't play: its title page opens the list again (dxbi-tv.js)
    val veraPickFailed: kotlinx.coroutines.flow.Flow<String> = engine.events
        .filter { (name, args) -> name == "VeraPickFailed" && args?.optString("videoId").orEmpty().isNotEmpty() }
        .map { (_, args) -> args?.optString("videoId").orEmpty() }

    /** [transient]: the page couldn't start it for a reason that isn't the route's; it's tried again next time. */
    data class ResumeFallback(val title: Title, val startingToken: Int, val videoId: String?, val viewer: String?, val link: String? = null, val transient: Boolean = false, val fromPage: Boolean = false)

    private val pageResumeFallback = engine.events
        .filter { (name, args) -> name == "VeraResumeFailed" && args?.optString("id").orEmpty().isNotEmpty() }
        .map { (_, args) ->
            val id = args?.optString("id").orEmpty()
            val type = args?.optString("type").orEmpty()
            val who = args?.text("viewer")
            val title = veraResumed?.takeIf { who == viewer.value?.id && it.id == id && it.type == type } ?: Title(id, type, "")
            ResumeFallback(title, args?.optInt("nextToken") ?: 0, args?.text("videoId"), who, args?.text("link"), args?.optBoolean("transient", false) == true)
        }
        .filter(::veraFallbackCurrent)
        .map { it.copy(fromPage = true) }

    /** Home's own fallbacks and the page's VeraResumeFailed for the viewer on screen (pure: nothing is marked here) */
    val veraResumeFailed = kotlinx.coroutines.flow.merge(localResumeFallback, pageResumeFallback)
        .filter(::veraFallbackCurrent)

    /**
     * The one collector of [veraResumeFailed] took [fallback]: the page's route is marked here, once per event (a
     * filter on the cold flow ran once per collector). Home's own was already marked by [veraResumeFallsBack].
     */
    fun veraResumeFallbackTaken(fallback: ResumeFallback) {
        val who = fallback.viewer ?: return
        if (fallback.fromPage) veraResumeFallbackSeen(resumeRoutes, who, fallback.videoId ?: fallback.title.id, fallback.link, fallback.transient)
    }

    private fun veraFallbackCurrent(fallback: ResumeFallback): Boolean =
        fallback.viewer != null && fallback.viewer == viewer.value?.id &&
            (fallback.startingToken == 0 || com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting.isCurrent(fallback.startingToken))

    // Vera: a finished download played as its title's own (VeraSaved.kt): the page's player link for the saved
    // file (the episodes saved after it are Up next), its refusal (P0-A #7: deny, or unavailable when the title
    // couldn't be checked), or Missing when the page can't answer now (VeraPlayAnswer.savedOutcome decides then).
    // found: the class the page found for the title online (AdultSafetySpec foundStored), null when it found none
    suspend fun veraSavedLink(saved: JSONObject, next: JSONArray, wait: Boolean = true, veraViewer: String? = null): VeraSavedAnswer {
        // (a page still starting is waited for, when [wait]: played on its own, a download's time reaches the
        // page only later, when it's ready)
        if (!engine.ready.value && (!wait || withTimeoutOrNull(20_000) { engine.ready.first { it } } == null)) return VeraSavedAnswer(VeraPlayAnswer.Missing, null)
        val args = JSONObject().put("method", "phone.veraSavedLink").put("args", JSONArray().put(saved).put(next))
        if (veraViewer != null) args.put("viewer", veraViewer)
        val res = runCatching { engine.call("dx", args, 8_000) }.getOrNull()
        return VeraSavedAnswer(VeraPlayAnswer.read(res, playerLinksOnly = true), VeraPlayAnswer.foundOf(res))
    }

    /** How subtitles start now for a download's file ([saved]: its stream), or null when the page can't say */
    suspend fun veraSubtitleStart(saved: JSONObject, veraViewer: String?): JSONObject? {
        if (!engine.ready.value) return null
        val subtitles = saved.optJSONArray("subtitles") ?: JSONArray()
        val languages = JSONArray((0 until subtitles.length()).map { subtitles.optJSONObject(it)?.optString("lang").orEmpty() })
        val args = JSONObject().put("method", "phone.veraSubtitleStart").put("args", JSONArray().put(languages))
        if (veraViewer != null) args.put("viewer", veraViewer)
        return try {
            engine.call("dx", args, 2_000) as? JSONObject
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            android.util.Log.w("Vera", "A download starts its subtitles as it was saved: ${e.message}")
            null
        }
    }

    /** P0-A: 18+ on now for [who] (the page's rules for that profile say so, and it's no kids profile); unknown is off */
    fun veraAdultOn(who: String?): Boolean {
        val r = rulesSnapshot.value
        val v = viewer.value
        return VeraPlayAnswer.adultOn(who, r?.viewerId, r?.adultContent, r?.kidsAge, if (v?.id == who) v?.kids else true)
    }

    suspend fun veraPlayLink(link: String, viewer: String?, fromStart: Boolean = false, nextToken: Int = 0, savedReplay: String? = null): VeraPlayAnswer.Launch =
        VeraPlayAnswer.launch(ask("play", JSONObject().put("link", link).put("fromStart", fromStart).put("nextToken", nextToken)
            .put("viewer", viewer).put("savedReplay", savedReplay)))

    // ---------------------------------------------------------------------------------------------
    // Search

    fun search(query: String, viewerId: String) {
        startSearch(query, viewerId, null)
    }

    // ([instead]: only while that's still the newest search: one typed meanwhile isn't replaced by its older words. REV 122)
    private fun startSearch(query: String, viewerId: String, instead: SearchRequest?) {
        val focus = com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchFocus
        val request = SearchRequest(java.util.UUID.randomUUID().toString(), focus.keyOf(viewerId, query), query, viewerId)
        synchronized(searchPolicy.emitLock) {
            if (instead != null && searchRequest.value !== instead) return
            searchRequest.value = request
            searchJob?.cancel()
            searchPolicy.cancelAgeJob()
            searchPolicy.rawRows = emptyList()
            searchPolicy.rawErrors = emptyList()
            searchPolicy.rawRequest = request
            searchPolicy.stateFlow.value = null
        }
        val job = session.launchForViewer(start = kotlinx.coroutines.CoroutineStart.LAZY) {
            val startedMs = android.os.SystemClock.elapsedRealtime()
            val began = veraNow()
            val loggedKeys = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
            val requestedAges = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
            val firstResult = java.util.concurrent.atomic.AtomicBoolean(true)
            val allResults = java.util.concurrent.atomic.AtomicBoolean(true)
            val allAi = java.util.concurrent.atomic.AtomicBoolean(true)
            // (when the lists that aren't AI's had all answered; 0: not yet)
            val ordinaryMs = java.util.concurrent.atomic.AtomicLong(0)
            val deadlineJob = launch {
                delay(10_000)
                if (searchRequest.value !== request || viewer.value?.id != viewerId) return@launch
                if (com.notdxbi.dxbi.tv.diagnostics.VeraOpTimes.owner == null) com.notdxbi.dxbi.tv.diagnostics.VeraOpTimes.note("waiting", "search results", veraSince(began))
                if (searchPolicy.rawRequest !== request || searchPolicy.rawRows.isEmpty()) {
                    if (loggedKeys.add("slow")) engine.veraLog("search", "slow", JSONObject().put("seconds", 10))
                } else {
                    reportSearchProblems(request, viewerId, searchPolicy.rawRows, searchPolicy.rawErrors, timedOut = true, startedMs = startedMs, loggedKeys = loggedKeys)
                }
            }
            try {
                // (however long the engine takes to start, only a newer search lets this one go: REV 60)
                var matchedBundle: AddonBundle? = null
                veraAwaitSideChannels {
                    kotlinx.coroutines.flow.combine(engine.ready, addonBundle, rulesSnapshot, searchRequest) { up, bundle, rules, now ->
                        val settled = up && bundle != null && bundle.settled && bundle.viewer == viewerId && rules != null && rules.viewerId == viewerId
                        if (now === request && settled) matchedBundle = bundle
                        now !== request || settled
                    }.first { it }
                }
                if (searchRequest.value !== request || viewer.value?.id != viewerId) return@launchForViewer
                val bundle = matchedBundle ?: return@launchForViewer
                // (not called off once every list answered: a kids profile's titles can still be being decided)
                launch {
                    delay(searchPolicy.lateThresholdMs)
                    searchPolicy.markLate(request, viewerId)
                }
                net.addons.searchCatalogs(bundle.addons, query, ai = com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.searchAi.value) { rows, errs ->
                    synchronized(searchPolicy.emitLock) {
                        if (searchRequest.value !== request || searchPolicy.rawRequest !== request || viewer.value?.id != viewerId) return@searchCatalogs
                        searchPolicy.rawRows = rows
                        searchPolicy.rawErrors = errs
                    }
                    searchPolicy.emitSearch(request, viewerId, rows, requestedAges, this@launchForViewer)
                    val waiting = rows.any { it.state == Load.Loading || it.state == Load.None }
                    if (rows.any { it.state == Load.Ready } && firstResult.getAndSet(false)) {
                        com.notdxbi.dxbi.tv.diagnostics.VeraOpTimes.add("search first result", veraSince(began))
                    }
                    // (REV 121: the AI lists are timed apart: what Search waits for is the others)
                    val (aiRows, ordinary) = rows.partition { com.notdxbi.dxbi.tv.phone.ui.search.veraAiCatalog(it.id, it.name) }
                    fun allIn(list: List<VeraAddonClient.RawCatalogRow>) = list.none { it.state == Load.Loading || it.state == Load.None }
                    if ((ordinary.isNotEmpty() || !waiting) && allIn(ordinary) && allResults.getAndSet(false)) {
                        ordinaryMs.set(android.os.SystemClock.elapsedRealtime())
                        if (ordinary.isNotEmpty() || rows.isEmpty())
                            com.notdxbi.dxbi.tv.diagnostics.VeraOpTimes.add("search results", veraSince(began), failed = ordinary.isNotEmpty() && ordinary.none { it.state == Load.Ready })
                    }
                    if (aiRows.isNotEmpty() && allIn(aiRows) && allAi.getAndSet(false)) {
                        com.notdxbi.dxbi.tv.diagnostics.VeraOpTimes.add("AI search lists", veraSince(began), failed = aiRows.none { it.state == Load.Ready })
                    }
                    if (!waiting) {
                        deadlineJob.cancel()
                        reportSearchProblems(request, viewerId, rows, errs, timedOut = false, startedMs = startedMs, loggedKeys = loggedKeys, settledMs = ordinaryMs.get())
                    }
                }
            } finally {
                deadlineJob.cancel()
            }
        }
        // (the newest search's job is the one kept, to be called off: two can be asked for at once)
        synchronized(searchPolicy.emitLock) {
            if (searchRequest.value === request && searchPolicy.rawRequest === request) {
                searchJob = job
                job.start()
            } else job.cancel()
        }
    }

    private fun reportSearchProblems(
        request: SearchRequest,
        viewerId: String,
        rows: List<VeraAddonClient.RawCatalogRow>,
        errors: List<VeraAddonClient.AddonErrorInfo>,
        timedOut: Boolean,
        startedMs: Long,
        loggedKeys: MutableSet<String>,
        settledMs: Long = 0,
    ) {
        if (searchRequest.value !== request || viewer.value?.id != viewerId) return
        fun once(key: String, code: String, details: JSONObject = JSONObject()) {
            if (loggedKeys.add(key)) engine.veraLog("search", code, details)
        }
        val errByIdx = errors.associateBy { it.index }
        // (an AI search list taking more than 10 s is what it does for a query its server hasn't been asked yet: not
        // a problem, unless it fails)
        fun ai(row: VeraAddonClient.RawCatalogRow) = com.notdxbi.dxbi.tv.phone.ui.search.veraAiCatalog(row.id, row.name)
        val waitingCount = rows.count { (it.state == Load.Loading || it.state == Load.None) && !(timedOut && ai(it)) }
        rows.forEachIndexed { idx, row ->
            val err = errByIdx[idx]
            val addon = sanitizeAddonName(row.addonName)
            if (err != null) {
                val d = JSONObject().put("addon", addon)
                if (err.errorCode != null) d.put("errorCode", err.errorCode)
                if (err.unexpectedResponse) d.put("error", "UnexpectedResponse")
                once("err$idx", "addon", d)
            } else if (timedOut && !ai(row) && (row.state == Load.Loading || row.state == Load.None)) {
                once("time$idx", "timeout", JSONObject().put("addon", addon).put("seconds", 10))
            }
        }
        if (rows.isNotEmpty() && (timedOut || waitingCount == 0) && rows.none { it.state == Load.Ready }) {
            once("none", "none")
        }
        if (timedOut && rows.isNotEmpty() && waitingCount > 0) {
            once("slow", "slow", JSONObject().put("seconds", 10))
        }
        if (!timedOut && rows.isNotEmpty() && waitingCount == 0) {
            val elapsed = (((settledMs.takeIf { it > 0 } ?: android.os.SystemClock.elapsedRealtime()) - startedMs) / 1000.0).toInt()
            if (elapsed >= 10) once("settled", "settled", JSONObject().put("seconds", elapsed))
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Account and viewers

    /** Signs in; null when it worked, else what went wrong */
    suspend fun signIn(email: String, password: String): String? =
        authenticate(JSONObject().put("email", email).put("password", password), refused = "That email and password didn't work.")

    /** Signs in with what link.stremio.com gave for a code a phone said yes to (TV) */
    suspend fun signInWithToken(token: String): String? =
        authenticate(JSONObject().put("token", token), refused = "Vera couldn't sign in with that code. Try again.")

    private suspend fun authenticate(who: JSONObject, refused: String): String? {
        if (!veraSignOut.settled()) return VERA_GUEST_UNCONFIRMED
        ask("signIn", who)
        val answer = withTimeoutOrNull(20_000) {
            // (an error of something else, such as the addons' update, says nothing about this sign-in)
            engine.events.filter { (name, about) ->
                name == "UserAuthenticated" ||
                    name == "Error" && (about?.optJSONObject("source")?.text("event") ?: "UserAuthenticated") == "UserAuthenticated"
            }.first()
        } ?: return "Vera couldn't connect. Check your connection and try again."
        if (answer.first == "UserAuthenticated") return null
        return answer.second?.optJSONObject("error")?.text("message") ?: refused
    }

    fun signOut() = scope.launch {
        // (written before anything else: closing the app right after the tap can't lose it)
        veraSignOut.begin()
        withContext(Dispatchers.IO) { cache.edit().putBoolean("signingOut", true).putBoolean("guest", false).commit() }
        // Vera (REV 88): wipe all per-account & per-viewer state, secrets, caches, and offline replays
        veraClearAccountState(signingOut = true)
        veraSignInSettled()
        kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { runCatching { veraStartupFile.delete() } }
        guest.value = false
        veraSignOut.finish()
    }

    /** Vera settings → Play videos in: another app (VLC, mpv…) rather than dx.bi's player */
    val playInOtherApp = MutableStateFlow(cache.getBoolean("playInOtherApp", false))

    fun setPlayInOtherApp(on: Boolean) {
        playInOtherApp.value = on
        cache.edit().putBoolean("playInOtherApp", on).apply()
    }

    /** Browsing without an account (Stremio allows it: no sync, no library on other devices) */
    val guest = MutableStateFlow(cache.getBoolean("guest", false))

    // Vera (REV 194): the page's side too: with the last account's marker still there (a cold start that lost the
    // account) and Stremio confirming no one is signed in, its viewers go as on a sign-out (cloudSync.enterGuest).
    // Vera (REV 195): guest mode starts only once the page has done that: before, it started at once and a page that
    // couldn't confirm left the last account's viewers on show, and what the guest made went to that account on its
    // next sign-in. Returns the problem to show (the page keeps the choice and carries it out once it confirms).
    suspend fun continueAsGuest(): String? {
        if (!veraSignOut.settled()) return VERA_GUEST_UNCONFIRMED
        val ok = (dx("phone.veraContinueAsGuest") as? JSONObject)?.optBoolean("ok") == true
        if (!ok) return VERA_GUEST_UNCONFIRMED
        veraSignInSettled()
        veraFromGuest = false
        guest.value = true
        cache.edit().putBoolean("guest", true).apply()
        return null
    }

    // Vera: a guest asking to sign in only sees the sign-in screen. Their state is cleared once an account
    // signs in (the account watch treats it as switching accounts), never before: "Continue without an
    // account" goes back to browsing as they were. (Not saved: a restart before signing in is still a guest.)
    @Volatile private var veraFromGuest = false

    fun guestSignIn() {
        veraFromGuest = true
        guest.value = false
    }

    // ---------------------------------------------------------------------------------------------
    // Addons

    fun loadAddons() = scope.launch {
        ask("load", JSONObject().put("field", "installed_addons").put("model", "InstalledAddonsWithFilters").put("args", JSONObject().put("request", JSONObject().put("type", JSONObject.NULL))))
    }

    /** Stremio's addon lists: "official" or "community" */
    fun loadRemoteAddons(catalog: String) = scope.launch {
        val request = JSONObject().put("base", "https://v3-cinemeta.strem.io/manifest.json")
            .put("path", JSONObject().put("resource", "addon_catalog").put("type", "all").put("id", catalog).put("extra", JSONArray()))
        ask("load", JSONObject().put("field", "remote_addons").put("model", "CatalogWithFilters").put("args", JSONObject().put("request", request)))
    }

    /** Each returns null when it worked, else what went wrong */
    suspend fun install(addon: Addon): String? = attempt("addonInstall", JSONObject().put("transportUrl", addon.transportUrl)) { loadHome(forceNetwork = true) }
    suspend fun uninstall(addon: Addon): String? = attempt("addonUninstall", JSONObject().put("transportUrl", addon.transportUrl)) { loadHome(forceNetwork = true) }
    suspend fun installFromLink(url: String): String? = attempt("addonFromUrl", JSONObject().put("url", url)) { loadHome(forceNetwork = true) }

    private suspend fun attempt(op: String, args: JSONObject, after: suspend () -> Unit): String? = try {
        engine.call(op, args)
        after()
        null
    } catch (e: Exception) {
        e.message ?: "That didn't work"
    }

    // ---------------------------------------------------------------------------------------------
    // Stremio's settings, Customise Home, reviews

    fun updateSettings(changes: JSONObject) = scope.launch { ask("updateSettings", JSONObject().put("changes", changes)) }

    /** Re-probes the configured streaming server when Core left it in Err (never while Loading). */
    fun reloadStreamingServer() {
        val url = profileSettings.value.text("streamingServerUrl")?.trim().orEmpty()
        if (url.isEmpty()) return
        if (streamingServer.value?.optString("state") != "Err") return
        scope.launch {
            ask(
                "dispatch",
                JSONObject().put(
                    "action",
                    JSONObject()
                        .put("action", "StreamingServer")
                        .put("args", JSONObject().put("action", "Reload")),
                ),
            )
        }
    }

    @Volatile private var veraLayoutSaveJob: Job? = null
    @Volatile private var veraLayoutRefreshJob: Job? = null
    @Volatile private var veraPendingLayoutSave: Pair<String, JSONObject>? = null
    private val veraLayoutGen = java.util.concurrent.atomic.AtomicLong(0L)
    @Volatile private var veraBillboardViewer: String? = cache.getString("x.billboardViewer", null)
    private val veraBillboardGen = java.util.concurrent.atomic.AtomicLong(0L)
    private val veraBillboardSeq = MutableStateFlow(0)
    @Volatile private var veraBillboardLaterJob: Job? = null
    @Volatile private var veraBillboardUpgradeJob: Job? = null
    val veraRefreshing = MutableStateFlow(false)
    /** From a pull to refresh until all of its answers are in: Home takes each one at once (the spinner stops sooner) */
    val veraPulled = MutableStateFlow(false)
    @Volatile private var veraCacheViewer: String? = cache.getString("x.cacheViewer", null)
    private val veraPullGen = java.util.concurrent.atomic.AtomicLong(0L)
    @Volatile private var veraPullRefreshJob: Job? = null

    private fun veraCancelPendingLayoutSave() {
        veraLayoutGen.incrementAndGet()
        veraLayoutSaveJob?.cancel()
        veraLayoutSaveJob = null
        veraLayoutRefreshJob?.cancel()
        veraLayoutRefreshJob = null
        veraPendingLayoutSave = null
        veraBillboardGen.incrementAndGet()
        veraBillboardUpgradeJob?.cancel()
        veraBillboardUpgradeJob = null
        veraBillboardLaterJob?.cancel()
        veraBillboardLaterJob = null
        veraPullGen.incrementAndGet()
        veraPullRefreshJob?.cancel()
        veraPullRefreshJob = null
        veraRefreshing.value = false
        veraPulled.value = false
    }

    private fun registerDefaultSessionCleanups() {
        session.registerViewerCleanup("stremio.viewerState") {
            playbackRequest.incrementAndGet()
            lastOpenKey = ""
            lastOpenAt = 0L
            veraCancelPendingLayoutSave()
            veraLibraryIds.value = null
            homePolicy.reset()
            searchPolicy.reset()
            detailsAgeRetry.cancelActive()
            openTarget.value = null
            nativeMetaState.value = null
            veraStale.value = null
            boardLive.set(true)
            continueLive.set(true)
            billboardLive.set(true)
            airingLive.set(true)
            layoutLive.set(true)
            veraBillboardFetchGen.incrementAndGet()
            veraBillboardFetching = false
            veraBillboardFetchViewer = null
            billboard.value = emptyList()
            veraBillboardViewer = null
            veraBillboardReady.value = false
            veraCacheViewer = null
            forYou.value = null
            veraFresh.value = null
            veraMoodRows.value = null
            airing.value = emptyList()
            layout.value = HomeLayout.NONE
            boardState.value = null
            continueState.value = null
            cache.edit()
                .remove("board")
                .remove("continue_watching_preview")
                .remove("x.billboard")
                .remove("x.billboardViewer")
                .remove("x.cacheViewer")
                .remove("x.airing")
                .remove("x.forYou")
                .remove("x.fresh")
                .remove("x.moods")
                .remove("x.layout")
                .remove("x.myList")
                .apply()
        }
        session.registerAccountCleanup("stremio.accountState") { signingOut ->
            preloadedCtx = null
            preloadedStartup = null
            engine.clearSideChannels()
            veraAgesSeeded = false
            detailsAgeRetry.clearAll()
            viewers.value = emptyList()
            viewer.value = null
            homeLimits.clear()
            homeRowsUnsaved = false
            veraResumed = null
            resumeRoutes.clear()
            veraBillboardFor = null
            veraRulesSeen = null
            searchPolicy.reset(clearRequest = true)
            if (signingOut) {
                veraLastAccount = AccountWatchState()
                // Keep signedIn=false JSON (never null) so PhoneApp routes straight to SignInScreen instead of falling through to VeraStartup
                ctxState.value = JSONObject().put("signedIn", false)
                cache.edit().remove("ctx").apply()
                synchronized(this) {
                    veraBrowsingStarted = false
                    veraHomeStart = 0
                }
            }
            veraSeenAt.clear()
            veraSeenPending.clear()
        }
        session.registerAccountCleanup("VeraNet") { net.clearAccountCaches() }
        session.registerAccountCleanup("previews") { veraClearPreviews() }
        registerUiCleanups?.invoke(session.cleanup)
        session.registerAccountCleanup("VeraPlayerPrefs") { com.notdxbi.dxbi.tv.playback.VeraPlayerPrefs.clearAll(app) }
        session.registerAccountCleanup("stremio.profiles") { veraForgetProfiles() }
        session.registerKeyChangeCleanup("VeraNet") { net.onKeysChanged() }
        // (the viewer's addons and what they answered: the next viewer's own list comes with the switch)
        session.registerViewerCleanup("VeraStreamsAhead") { com.notdxbi.dxbi.tv.phone.net.VeraStreamsAhead.onViewerSwitch() }
        session.registerViewerCleanup("cast") { DevicePlatform.viewerSwitched() }
        session.registerKeyChangeCleanup("VeraStreamsAhead") { com.notdxbi.dxbi.tv.phone.net.VeraStreamsAhead.clear() }
    }

    private fun veraOnViewerSwitch() {
        session.onViewerSwitch()
    }

    /** Clears all account- and viewer-scoped Android state, caches, secrets, and offline replays on sign-out or account switch (REV 88). */
    private fun veraClearAccountState(signingOut: Boolean) {
        session.onAccountChange(signingOut)
    }

    /** Refreshes viewer state, VeraMe, Accent, and VeraLook immediately before loadHome() so new state is tagged with the new viewer (REV 87). */
    private suspend fun veraRefreshViewersNow() {
        (dx("phone.viewers") as? JSONObject)?.let { v ->
            val list = v.optJSONArray("list").objects().map {
                Viewer(it.optString("id"), it.optString("name"), it.text("colour"), it.optBoolean("kids"), it.text("image"), it.text("icon"))
            }
            viewers.value = list
            val cur = list.firstOrNull { it.id == v.optString("current") } ?: list.firstOrNull()
            veraSeeHomeLimits(cur)
            viewer.value = cur
            cur?.id?.let { veraCacheViewer = it; cache.edit().putString("x.cacheViewer", it).apply() }
            com.notdxbi.dxbi.tv.phone.ui.settings.VeraMe.me.value = cur
            com.notdxbi.dxbi.tv.phone.ui.settings.VeraMe.all.value = list
            com.notdxbi.dxbi.tv.phone.ui.Dx.veraAccent(v.text("accent"), v.optBoolean("ownAccent", true), v.optString("accentKey", ""))
            com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.viewer(cur?.id)
        }
    }

    private var veraAccentJob: Job? = null

    /** Saves the current viewer's accent colour ("", "poster", or a swatch key from VeraLook.ACCENT_HEX) immediately and syncs to the plugin. */
    fun veraSetAccent(key: String) {
        val hex = com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.ACCENT_HEX[key]
        val own = hex != null
        com.notdxbi.dxbi.tv.phone.ui.Dx.veraAccent(
            hex ?: com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.ACCENT_HEX["amber"],
            own,
            key,
        )
        val id = viewer.value?.id ?: return
        veraAccentJob?.cancel()
        veraAccentJob = session.launchForViewer {
            dx("phone.veraSaveProfile", id, JSONObject().put("accent", key), null, veraViewer = id)
            if (viewer.value?.id != id) return@launchForViewer
            (dx("phone.viewers", veraViewer = id) as? JSONObject)?.let { v ->
                if (viewer.value?.id != id) return@let
                com.notdxbi.dxbi.tv.phone.ui.Dx.veraAccent(v.text("accent"), v.optBoolean("ownAccent", true), v.optString("accentKey", ""))
            }
        }
    }

    /** Called by VeraWho when deleting the active profile so stale Home/Search state clears immediately (REV 87). */
    fun veraNotifyViewerChanged() {
        scope.launch {
            veraSwitchLock.lock()
            try {
                veraSwitchStarts()
                try {
                    veraOnViewerSwitch()
                    veraRefreshViewersNow()
                } finally {
                    veraSwitchEnded()
                }
                if (veraBrowsingStarted) { loadHome(); veraReadAgain(viewer.value?.id) }
                refreshExtras()
            } finally {
                veraSwitchLock.unlock()
            }
        }
    }

    /** Upgrades a profile's Home billboard from global stock fallback to its personalized AI slides once library & For you arrive (REV 86). */
    private fun veraUpgradeBillboard(who: String) {
        veraBillboardUpgradeJob?.cancel()
        veraBillboardUpgradeJob = session.launchForViewer {
            val arr = dx("phone.veraUpgradeBillboard", veraViewer = who) as? JSONArray ?: return@launchForViewer
            if (viewer.value?.id != who || arr.length() == 0) return@launchForViewer
            val next = arr.objects().map(Title::from)
            val withPoster = next.filter { it.poster != null }
            if (withPoster.isNotEmpty()) withTimeoutOrNull(4000) {
                com.notdxbi.dxbi.tv.phone.ui.home.VeraBillboard.warmPosters(app, withPoster)
            }
            if (viewer.value?.id != who) return@launchForViewer
            val bGen = veraBillboardGen.incrementAndGet()
            veraBillboardLaterJob?.cancel()
            billboard.value = next
            veraBillboardViewer = who
            veraBillboardReady.value = true
            veraBillboardSeq.value = veraBillboardSeq.value + 1
            com.notdxbi.dxbi.tv.phone.ui.home.VeraBillboard.upcoming(arr.objects().mapNotNull { o -> o.optString("veraNext").takeIf { n -> n.startsWith("https://") } })
            cache.edit().putString("x.billboard", arr.toString()).putString("x.billboardViewer", who).apply()
            veraBillboardLaterJob = session.launchForViewer {
                repeat(6) {
                    val reply = dx("phone.veraBillboardLater", veraViewer = who) as? JSONObject ?: return@launchForViewer
                    if (viewer.value?.id != who || veraBillboardGen.get() != bGen) return@launchForViewer
                    val late = reply.optJSONArray("items")
                    if (late != null && late.length() > 0) {
                        val updated = late.objects().map(Title::from)
                        val had = billboard.value.filter { it.poster != null }.mapTo(HashSet()) { it.type + ":" + it.id }
                        val fresh = updated.filter { it.poster != null && (it.type + ":" + it.id) !in had }
                        if (fresh.isNotEmpty()) withTimeoutOrNull(4000) {
                            com.notdxbi.dxbi.tv.phone.ui.home.VeraBillboard.warmPosters(app, fresh)
                        }
                        if (viewer.value?.id != who || veraBillboardGen.get() != bGen) return@launchForViewer
                        billboard.value = updated
                        veraBillboardViewer = who
                        veraBillboardReady.value = true
                        com.notdxbi.dxbi.tv.phone.ui.home.VeraBillboard.upcoming(late.objects().mapNotNull { o -> o.optString("veraNext").takeIf { n -> n.startsWith("https://") } })
                        cache.edit().putString("x.billboard", late.toString()).putString("x.billboardViewer", who).apply()
                    }
                    if (reply.optBoolean("done")) return@launchForViewer
                }
            }
        }
    }

    /** Pull-down-at-top refresh on Home (REV 86): clears the active profile's billboard/For you/Mood caches, syncs library, and reloads Home. */
    fun veraPullRefresh() {
        val who = viewer.value?.id ?: return
        if (veraRefreshing.value) return
        val myPullGen = veraPullGen.incrementAndGet()
        veraRefreshing.value = true
        veraPulled.value = true
        extrasJob?.cancel()
        veraBillboardFetchGen.incrementAndGet()
        veraBillboardFetching = false
        veraBillboardFetchJob?.cancel()
        veraBillboardFetchJob = null
        veraBillboardFetchViewer = null
        if (billboard.value.isEmpty()) veraBillboardReady.value = false
        veraBillboardUpgradeJob?.cancel()
        veraBillboardUpgradeJob = null
        veraBillboardLaterJob?.cancel()
        veraBillboardLaterJob = null
        veraPullRefreshJob?.cancel()
        veraPullRefreshJob = session.launchForViewer {
            try {
                val startSeq = veraBillboardSeq.value
                dx("phone.veraSoftRefresh", veraViewer = who)
                if (viewer.value?.id != who || veraPullGen.get() != myPullGen) return@launchForViewer
                loadHome(forceNetwork = true)
                refreshExtras()
                withTimeoutOrNull(4500) { veraBillboardSeq.first { it > startSeq } }
                if (veraPullGen.get() == myPullGen) veraRefreshing.value = false
                // (the slower rows: For you starts New for you and the moods, so what runs is looked at again each time)
                withTimeoutOrNull(60_000) {
                    while (true) (listOfNotNull(boardJob, extrasJob, moodRowsJob).firstOrNull { it.isActive } ?: break).join()
                    delay(500) // (the last answer on its way to the screen)
                }
            } finally {
                if (veraPullGen.get() == myPullGen) {
                    veraRefreshing.value = false
                    veraPulled.value = false
                }
            }
        }
    }

    /** Optimistically updates Home layout and saves to the plugin without triggering a full Home refetch storm (REV 84). */
    fun veraSaveLayoutQuiet(next: HomeLayout) {
        val who = viewer.value?.id ?: return
        val gen = veraLayoutGen.incrementAndGet()
        layoutLive.set(true)
        this.layout.value = next
        val data = JSONObject()
            .put("order", JSONArray(next.order))
            .put("hidden", JSONArray(next.hidden.toList()))
            .put("names", JSONObject(next.names))
        cache.edit().putString("x.layout", data.toString()).apply()
        veraPendingLayoutSave = who to data
        veraLayoutRefreshJob?.cancel()
        veraLayoutRefreshJob = null
        veraLayoutSaveJob?.cancel()
        veraLayoutSaveJob = session.launchForViewer {
            delay(180)
            if (viewer.value?.id != who || veraLayoutGen.get() != gen) return@launchForViewer
            veraPendingLayoutSave = null
            val res = dx("phone.veraSaveLayout", data, veraViewer = who) as? JSONObject
            if (res?.optBoolean("ok") != true && viewer.value?.id == who && veraLayoutGen.get() == gen) {
                veraRefreshLayoutQuiet()
            }
        }
    }

    /** Flushes any debounced quiet layout save immediately (e.g. when leaving Customise Home so refreshExtras never overwrites it). */
    fun veraFlushLayoutSave() {
        val pending = veraPendingLayoutSave ?: return
        val (who, data) = pending
        val gen = veraLayoutGen.get()
        veraPendingLayoutSave = null
        veraLayoutSaveJob?.cancel()
        veraLayoutSaveJob = null
        if (viewer.value?.id != who) return
        veraLayoutSaveJob = session.launchForViewer {
            if (viewer.value?.id != who || veraLayoutGen.get() != gen) return@launchForViewer
            val res = dx("phone.veraSaveLayout", data, veraViewer = who) as? JSONObject
            if (res?.optBoolean("ok") != true && viewer.value?.id == who && veraLayoutGen.get() == gen) {
                veraRefreshLayoutQuiet()
            }
        }
    }

    /** Refreshes only phone.layout (e.g. after Add to Home unhides a previously hidden mood row). */
    fun veraRefreshLayoutQuiet() {
        val who = viewer.value?.id ?: return
        if (veraPendingLayoutSave != null) return
        val gen = veraLayoutGen.get()
        veraLayoutRefreshJob?.cancel()
        veraLayoutRefreshJob = session.launchForViewer {
            val res = dx("phone.layout", veraViewer = who) as? JSONObject ?: return@launchForViewer
            if (viewer.value?.id != who || veraLayoutGen.get() != gen || veraPendingLayoutSave != null) return@launchForViewer
            layout.value = HomeLayout.from(res)
            cache.edit().putString("x.layout", res.toString()).apply()
        }
    }

    /** A title's scores and reviews (native Tier 1: Wikidata, MDBList, Wikipedia, TMDB, Kitsu) */
    suspend fun reviews(type: String, id: String, onScores: ((List<Score>) -> Unit)? = null): Reviews? = net.reviews.reviews(type, id, onScores = onScores)

    // ---------------------------------------------------------------------------------------------
    // Watch party (dx.bi's own: end-to-end encrypted, everyone streams from their own addons)

    suspend fun party(): JSONObject? = dx("phone.party.state") as? JSONObject

    /** Each returns null when it worked, else what went wrong */
    suspend fun startParty(name: String): String? = intoParty("phone.party.start", name)
    suspend fun joinParty(code: String, name: String): String? = intoParty("phone.party.join", code, name)

    /** For the viewer who pressed: a page that is still loading asks it later, and doesn't when another one is here by then */
    private suspend fun intoParty(method: String, vararg args: String): String? {
        val who = viewer.value?.id ?: return "Vera is still starting. Try again in a moment."
        return attempt("dx", JSONObject().put("method", method).put("args", JSONArray(args.toList())).put("viewer", who)) {}
    }

    fun rejoinParty() = scope.launch { dx("phone.party.rejoin") }
    fun leaveParty() = scope.launch { dx("phone.party.leave") }
    fun sayInParty(text: String) = scope.launch { dx("phone.party.say", text) }

    /** Vera settings, as the TV lists them */
    suspend fun settings(): List<Setting> = (ask("settings") as? JSONArray).objects().map(Setting::from)

    /** Your stats (dx.bi's Watch stats): { off: true } when they're switched off, null when the page didn't answer.
     *  Vera: the week starts on the day this phone's region starts it */
    suspend fun stats(): JSONObject? {
        val weekStart = java.util.Calendar.getInstance().firstDayOfWeek - java.util.Calendar.SUNDAY // (0 Sunday … 6)
        return dx("phone.stats", JSONObject().put("v", 2).put("weekStart", weekStart)) as? JSONObject
    }

    // Vera: the watch diary's answers and edits (vera/stats/api.js), as JSON text both ways, so a change of shape stays
    // in StatsBridge.kt and StoryBridge.kt. [viewer]: ask only while they are the one watching. null: no answer
    private val veraStatsBridge = StatsBridge { method, args, viewer -> dx(method, args, veraViewer = viewer) }
    private val veraStoryBridge = StoryBridge { method, args, viewer -> dx(method, args, veraViewer = viewer) }

    suspend fun veraStatsV3(json: String, viewer: String? = null): String? = veraStatsBridge.stats(json, viewer)
    suspend fun veraStatsHistory(json: String, viewer: String? = null): String? = veraStatsBridge.history(json, viewer)
    suspend fun veraStatsDecadeTitles(json: String, viewer: String? = null): String? = veraStatsBridge.decadeTitles(json, viewer)
    suspend fun veraStatsDeleteLine(json: String, viewer: String? = null): String? = veraStatsBridge.deleteLine(json, viewer)
    suspend fun veraStatsSetOpinion(json: String, viewer: String? = null): String? = veraStatsBridge.setOpinion(json, viewer)
    suspend fun veraStatsHide(json: String, viewer: String? = null): String? = veraStatsBridge.hide(json, viewer)
    suspend fun veraStatsDeleteAll(json: String, viewer: String? = null): String? = veraStatsBridge.deleteAll(json, viewer)
    suspend fun veraStatsRemoveImport(json: String, viewer: String? = null): String? = veraStatsBridge.removeImport(json, viewer)
    suspend fun veraStatsStory(json: String, viewer: String? = null): String? = veraStoryBridge.story(json, viewer)

    suspend fun saveSetting(key: String, value: Any?) {
        ask("saveSetting", JSONObject().put("key", key).put("value", value ?: JSONObject.NULL))
        if (key in veraKeyPrints) veraCheckKeys()
        veraSettingsChanged()
    }

    // Vera: the caches tied to a key (About, logo picks, TMDB's memory) follow the keys whichever way they change:
    // saved on this phone, or synced in from another device (the page writes plugin-settings either way).
    // Fingerprints only, never the keys themselves.
    private val veraPluginPrefs = app.getSharedPreferences("plugin-settings", Context.MODE_PRIVATE)
    private var veraKeyPrints: Map<String, String> = veraReadKeyPrints()
    private val veraKeyListener = android.content.SharedPreferences.OnSharedPreferenceChangeListener { _, key ->
        if (key == null || key == "dxbi" || key == com.notdxbi.dxbi.tv.diagnostics.VeraPluginSecrets.SECRETS_REV_KEY) veraCheckKeys()
        if (key == null || key == "dxbi") veraBillboardSeconds.value = veraReadBillboardSeconds()
    }
    /** Seconds between the phone card's titles, 0: it doesn't change. It follows the saved setting, so Home never asks the page */
    val veraBillboardSeconds = MutableStateFlow(veraReadBillboardSeconds())
    // (from what is saved now, not veraPluginSettings: synced settings are saved one after another, and its cache can
    // keep the values from before the last one)
    private fun veraReadBillboardSeconds(): Int = VeraPluginSettings.fromJson(veraPluginPrefs.getString("dxbi", null)).billboardSeconds
    init {
        // (held in a field: SharedPreferences keeps its listeners weakly)
        veraPluginPrefs.registerOnSharedPreferenceChangeListener(veraKeyListener)
    }

    private fun veraReadKeyPrints(): Map<String, String> {
        val raw = veraPluginPrefs.getString("dxbi", null)
        val effective = veraPluginSettings(app)
        val model = runCatching { JSONObject(raw ?: "{}").optString("veraAiModel", "") }.getOrDefault("")
        return mapOf(
            "tmdbKey" to effective.tmdbKey,
            "tvdbKey" to effective.tvdbKey,
            "mdblistKey" to effective.mdblistKey,
            "veraOpenRouterKey" to effective.veraOpenRouterKey,
            "veraAiModel" to model,
        ).mapValues { VeraPluginSettings.fingerprint(it.value) }
    }

    /** Clears the key-bound caches when a key's fingerprint changed since the last look (each change clears once) */
    private fun veraCheckKeys() {
        val now = veraReadKeyPrints()
        val before: Map<String, String>
        synchronized(this) {
            before = veraKeyPrints
            if (now == before) return
            veraKeyPrints = now
        }
        session.onKeyChange()
        if (now["tmdbKey"] != before["tmdbKey"] || now["mdblistKey"] != before["mdblistKey"]) {
            scope.launch(Dispatchers.IO) { com.notdxbi.dxbi.tv.diagnostics.VeraHttp.evictApiCache() }
        }
    }

    // Vera: Home's rows follow the settings once they stop changing (each switch used to ask for them all)
    private var veraSettingsRefresh: Job? = null
    private fun veraSettingsChanged() {
        veraSettingsRefresh?.cancel()
        veraSettingsRefresh = session.launchForViewer {
            delay(1200)
            veraBillboardFetchGen.incrementAndGet()
            veraBillboardFetching = false
            veraBillboardFetchJob?.cancel()
            veraBillboardFetchJob = null
            veraBillboardFetchViewer = null
            refreshExtras()
        }
    }

    // Vera: "Who's watching?" (ui/VeraWho.kt), with the computer's rules (dx.bi's plugin, phone.vera*)
    // ([forNextStart]: a profile was changed while Vera is open. The next start goes by the saved profiles until the engine
    // has answered, so a new PIN has to be in them; what is on screen now isn't decided again)
    fun veraLoadStartup(forNextStart: Boolean = false) = scope.launch {
        if (!forNextStart) veraStartupProblem.value = false
        val gen = synchronized(veraLock) { session.accountGeneration.get() }
        val before = AccountWatchState.from(account.value)
        val profiles = dx("phone.veraProfiles") as? JSONObject
        synchronized(veraLock) {
            // (the account changed while they were asked for: they were the last one's)
            if (gen != session.accountGeneration.get()) return@launch
            // (not loaded: "Try again" unless a picker is there to choose from)
            if (profiles == null) {
                if (!forNextStart) veraStartupProblem.value = !veraStartupFresh.value && veraStartupProfiles.value?.optBoolean("show") != true
                return@launch
            }
            if (!forNextStart) {
                veraStartupProfiles.value = profiles
                veraStartupFresh.value = true
            }
        }
        DevicePlatform.noteProfiles(app, profiles)
        // (kept for the next start, with the account they're for: the picker opens with them while the
        // engine starts. Not when no one is signed in, or the account changed while they were asked for.)
        val cur = AccountWatchState.from(account.value)
        val sameAccount = cur.key.isNotEmpty() && (cur.key == before.key || (!before.hasId && before.key.isNotEmpty() && cur.hasId))
        val text = if (sameAccount) JSONObject(profiles.toString()).put("_account", cur.key).toString() else null
        preloadedStartup = null
        withContext(Dispatchers.IO) {
            runCatching { if (text != null) veraStartupFile.writeText(text) else veraStartupFile.delete() }
        }
    }

    @Synchronized fun veraStartBrowsing() {
        if (veraBrowsingStarted) return
        veraBrowsingStarted = true
        veraLoadHome()
    }

    // the engine's page is parked for this start (its ready step): Home may load
    @Synchronized private fun veraParked() { veraParkedStart++ }

    // Home's rows and extras: once per engine start, once browsing has started and the page is parked
    @Synchronized private fun veraLoadHome() {
        if (!veraBrowsingStarted || !engine.ready.value || veraParkedStart == 0 || veraHomeStart == veraParkedStart) return
        veraHomeStart = veraParkedStart
        scope.launch { loadHome(); refreshExtras() }
    }

    // Vera: any of the plugin's phone.vera* calls (profiles edited on the phone: vera/patch.mjs section 20)
    suspend fun veraCall(method: String, vararg args: Any?): Any? = dx(method, *args)

    suspend fun veraWrongVideo(who: String?, option: StreamOption): Boolean {
        val saved = veraCallForViewer(who, "phone.veraStreamWrong", option.index, option.veraWant()) == true
        if (saved) veraSettingsChanged()
        return saved
    }

    // Vera: per-viewer Home recommendation impressions (debounced 2h in memory after bridge ack) and title-page dwell (REV 69)
    private val veraSeenAt = java.util.concurrent.ConcurrentHashMap<String, Long>()
    private val veraSeenPending = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
    fun veraNoteSeen(viewerId: String?, items: List<Title>) {
        if (viewerId.isNullOrBlank() || items.isEmpty() || viewer.value?.id != viewerId) return
        val now = System.currentTimeMillis()
        val fresh = items.filter { t ->
            val key = "$viewerId:${t.id}"
            (t.type == "movie" || t.type == "series") && t.id.startsWith("tt") &&
                (now - (veraSeenAt[key] ?: 0L)) >= 2 * 3600_000L &&
                veraSeenPending.add(key)
        }
        if (fresh.isEmpty()) return
        val keys = fresh.map { "$viewerId:${it.id}" }
        val keySet = keys.toSet()
        val job = session.launchForViewer {
            if (viewer.value?.id != viewerId) return@launchForViewer
            val arr = JSONArray()
            fresh.forEach { arr.put(JSONObject().put("id", it.id).put("type", it.type).put("name", it.name)) }
            val res = veraCallForViewer(viewerId, "phone.veraForYouSignal", viewerId, JSONObject().put("kind", "seen").put("items", arr))
            if ((res as? JSONObject)?.optBoolean("ok") == true) {
                val doneAt = System.currentTimeMillis()
                keys.forEach { veraSeenAt[it] = doneAt }
            }
        }
        job.invokeOnCompletion { veraSeenPending.removeAll(keySet) }
    }
    fun veraNoteDwell(viewerId: String?, type: String, id: String, name: String, ms: Long) {
        val cur = viewer.value
        if (viewerId.isNullOrBlank() || ms < 400L || cur?.id != viewerId || cur.kids) return
        session.launchForViewer {
            val now = viewer.value
            if (now?.id != viewerId || now.kids) return@launchForViewer
            veraCallForViewer(viewerId, "phone.veraForYouSignal", viewerId, JSONObject().put("kind", "dwell").put("type", type).put("id", id).put("name", name).put("ms", ms))
        }
    }
    // A tap can outlive the detail page, but never the viewer who made it.
    internal fun titleRating(who: String, title: Title, kind: String, result: (JSONObject?) -> Unit) {
        session.launchForViewer(Dispatchers.Main.immediate) {
            if (viewer.value?.let { it.id == who && !it.kids } != true) return@launchForViewer
            val payload = JSONObject().put("kind", kind).put("type", title.type)
                .put("id", title.id).put("name", title.name)
            val reply = try {
                veraCallForViewer(who, "phone.veraForYouSignal", who, payload) as? JSONObject
            } catch (cancel: kotlinx.coroutines.CancellationException) {
                throw cancel
            } catch (failure: Exception) {
                android.util.Log.w("Vera", "Title rating request failed (${failure.javaClass.simpleName})")
                null
            }
            if (viewer.value?.let { it.id == who && !it.kids } == true) {
                result(reply?.takeIf { it.optBoolean("ok") && it.has("rating") })
            }
        }
    }

    fun veraNoteSignal(viewerId: String?, kind: String, type: String, id: String, name: String) {
        val cur = viewer.value
        if (viewerId.isNullOrBlank() || !id.startsWith("tt") || cur?.id != viewerId || cur.kids) return
        session.launchForViewer {
            val now = viewer.value
            if (now?.id != viewerId || now.kids) return@launchForViewer
            veraCallForViewer(viewerId, "phone.veraForYouSignal", viewerId, JSONObject().put("kind", kind).put("type", type).put("id", id).put("name", name))
        }
    }

    /** Flushes pending debounced recommendation signals into sync storage when the phone app backgrounds or stops. */
    fun veraFlushSignals() {
        val cur = viewer.value
        val who = cur?.id
        if (who.isNullOrBlank() || cur.kids) return
        session.launchForViewer {
            val now = viewer.value
            if (now?.id != who || now.kids) return@launchForViewer
            runCatching { veraCallForViewer(who, "phone.veraForYouSignal", who, JSONObject().put("kind", "flush")) }
        }
    }

    suspend fun veraCallForViewer(viewerId: String?, method: String, vararg args: Any?): Any? {
        if (viewerId == null || viewer.value?.id != viewerId) return null
        return dx(method, *args, veraViewer = viewerId)
    }

    private fun veraSwitchStarts() {
        session.beginSwitch()
    }

    /** The switch is over: Home's models that came during it are taken now (they used to be dropped, REV 105 review) */
    private fun veraSwitchEnded() {
        session.endSwitch()
    }

    /**
     * Continue Watching read again from Stremio for [who], when nothing came since Home was emptied for them: what
     * Stremio sent before the phone heard of the switch was put away with the last viewer's Home, and Stremio doesn't
     * send it again until it changes (Home's rows are loaded again; this one isn't loaded, it follows the library)
     */
    private suspend fun veraReadAgain(who: String?) {
        if (who == null || continueState.value != null) return
        val now = ask("get", JSONObject().put("field", "continue_watching_preview")) as? JSONObject ?: return
        if (session.switching || viewer.value?.id != who || continueState.value != null) return
        session.replayFieldNow("continue_watching_preview", now)
    }

    /**
     * Stremio switched profiles without the phone (a switch the phone gave up on after its 30 s, which then went
     * through; the plugin's viewer follows Stremio's profile within 3 s): Home follows, as if the profile had been
     * picked here, instead of showing that profile's rows under the last one's name (REV 105 review)
     */
    @Volatile private var veraFollowJob: Job? = null
    private fun veraFollowStremio() {
        if (!veraBrowsingStarted || veraSwitchLock.isLocked || veraFollowJob?.isActive == true) return
        veraFollowJob = scope.launch {
            for (wait in longArrayOf(300, 1000, 2000, 3500, 5000)) {
                delay(wait)
                // (a switch made here deals with it)
                if (veraSwitchLock.isLocked) return@launch
                val had = viewer.value?.id ?: return@launch
                val now = (dx("phone.viewers") as? JSONObject)?.optString("current").orEmpty()
                if (now.isEmpty() || now == had) continue
                veraSwitchLock.lock()
                try {
                    if (viewer.value?.id != had) return@launch
                    veraSwitchStarts()
                    try {
                        veraOnViewerSwitch()
                        veraRefreshViewersNow()
                    } finally {
                        veraSwitchEnded()
                    }
                    if (veraBrowsingStarted) { loadHome(); veraReadAgain(viewer.value?.id) }
                    refreshExtras()
                } finally {
                    veraSwitchLock.unlock()
                }
                return@launch
            }
        }
    }

    suspend fun veraChooseViewer(id: String, pin: String?): JSONObject? {
        val done = kotlinx.coroutines.CompletableDeferred<JSONObject?>()
        scope.launch {
            veraSwitchLock.lock()
            try {
                veraCancelPendingLayoutSave()
                val startedMs = veraNow()
                // (while the page still writes for this viewer; the TV stops once the switch went through)
                withContext(Dispatchers.Main) { DevicePlatform.saveCast() }
                val r = dx("phone.veraChooseViewer", id, pin) as? JSONObject
                if (r == null) {
                    com.notdxbi.dxbi.tv.diagnostics.VeraOpTimes.add("profile switch", veraSince(startedMs), failed = true)
                    com.notdxbi.dxbi.tv.diagnostics.VeraOpTimes.note("failed", "profile switch", veraSince(startedMs))
                }
                if (r?.optBoolean("ok") == true) {
                    val switched = (viewer.value?.id != null && id != viewer.value?.id) ||
                        (veraCacheViewer != null && id != veraCacheViewer) ||
                        (veraBillboardViewer != null && id != veraBillboardViewer)
                    veraSwitchStarts()
                    try {
                        if (switched) veraOnViewerSwitch()
                        veraRefreshViewersNow()
                    } finally {
                        veraSwitchEnded()
                    }
                    if (switched) com.notdxbi.dxbi.tv.diagnostics.VeraOpTimes.add("profile switch", veraSince(startedMs))
                    if (switched && veraBrowsingStarted) { loadHome(); veraReadAgain(viewer.value?.id) }
                    veraLoadStartup()
                    refreshExtras()
                }
                done.complete(r)
            } catch (t: Throwable) {
                done.completeExceptionally(t)
            } finally {
                veraSwitchLock.unlock()
            }
        }
        return done.await()
    }

    suspend fun veraAddViewer(name: String, pin: String? = null): JSONObject? {
        val done = kotlinx.coroutines.CompletableDeferred<JSONObject?>()
        scope.launch {
            veraSwitchLock.lock()
            try {
                val r = (if (!pin.isNullOrEmpty()) dx("phone.veraAddViewer", name, pin) else dx("phone.veraAddViewer", name)) as? JSONObject
                if (r?.optBoolean("ok") == true) {
                    val turn = veraHomeTurn.value
                    veraRefreshViewersNow()
                    if (veraHomeTurn.value != turn) veraAskHomeRows()
                }
                done.complete(r)
            } catch (t: Throwable) {
                done.completeExceptionally(t)
            } finally {
                veraSwitchLock.unlock()
            }
        }
        return done.await()
    }

    // Vera: kids profiles and hidden titles (dx.bi's plugin, phone.vera*): Hide and Allow for kids on a
    // title's page, Settings and Addons behind the parental PIN on a kids profile. Hidden: null when it failed
    suspend fun veraHide(t: Title, expectedViewer: String? = null): Boolean? {
        val who = expectedViewer ?: viewer.value?.id
        val r = dx("phone.veraHide", t.type, t.id, t.name, t.poster, veraViewer = who) as? JSONObject ?: return null
        if (who != null && viewer.value?.id != who) return null
        veraRulesSeen = t.type + ":" + t.id + ":" + r.optBoolean("hidden")
        refreshExtras()
        return r.optBoolean("hidden")
    }

    suspend fun veraAllow(type: String, id: String, pin: String?, expectedViewer: String? = null): JSONObject? = dx("phone.veraAllow", type, id, pin, veraViewer = expectedViewer ?: viewer.value?.id) as? JSONObject

    /** Vera: a series' episodes from TVDB, for names and pictures its addon left out (VeraEpisodeFill.kt) */
    suspend fun veraTvdbEpisodes(id: String): JSONObject? = net.tvdb.tvdbEpisodes(id)

    /** Vera: a film's About and cast (writers, release date, country, awards; with a TMDB/TVDB key, characters, photos, season posters & networks) */
    suspend fun veraAbout(type: String, id: String): JSONObject? = net.about.about(type, id)

    /** Vera: TMDB person bio + portrait for Cast & Crew scoped Search */
    suspend fun veraPersonInfo(id: Int?, name: String): JSONObject? = net.tmdb.personInfo(id, name)

    /** Vera: TMDB network or production studio info for scoped Search */
    suspend fun veraBrandInfo(kind: String, id: Int?, name: String): JSONObject? = net.tmdb.brandInfo(kind, id, name)

    suspend fun veraSearchShortcuts(query: String): List<JSONObject> = net.tmdb.searchShortcuts(query)

    suspend fun veraSearchEnrich(
        items: List<Pair<String, String>>,
        onBatch: (Map<String, JSONObject?>) -> Unit,
    ): VeraTmdbClient.EnrichSummary = net.tmdb.enrichSearch(items, onBatch)

    suspend fun veraSearchPoster(type: String, id: String, failedUrls: Set<String>): String? {
        net.tmdb.posterUrl(type, id)?.takeUnless { it in failedUrls }?.let { return it }
        return net.addons.findPosterFromAddons(addonBundle.value?.addons.orEmpty(), type, id, failedUrls)
    }

    /** Vera: a title's trailers and extras on their own, ready well before [veraMore]'s recommendations */
    suspend fun veraVideos(viewerId: String?, type: String, id: String): List<VeraMoreLikeEngine.MoreVideoRaw>? {
        if (viewerId.isNullOrEmpty() || viewer.value?.id != viewerId) return null
        val videos = net.moreLike.videosRaw(type.trim(), id.trim())
        return if (viewer.value?.id == viewerId) videos else null
    }

    suspend fun veraMore(viewerId: String?, type: String, id: String): JSONObject? {
        if (viewerId.isNullOrEmpty() || viewer.value?.id != viewerId) return null
        val s = veraPluginSettings(app)
        val aiMore = s.veraOpenRouterKey.isNotEmpty() && s.veraAiRerank
        if (aiMore) {
            repeat(2) { attempt ->
                val ans = veraCallForViewer(viewerId, "phone.veraMore", type, id)
                if (viewer.value?.id != viewerId) return null
                if (ans is JSONObject) return ans
                if (attempt == 0) delay(1200)
            }
            return null
        } else if (s.veraVectorMoreLike && engine.ready.value) {
            if (s.tmdbKey.trim().isNotEmpty()) {
                // Bounded single attempt when AI reranking is off: never wait on a cold or stuck engine
                // before falling through to fast native TMDB + Layer 2 catalog neighbors.
                val ans = withTimeoutOrNull(6_500) {
                    veraCallForViewer(viewerId, "phone.veraMore", type, id)
                }
                if (viewer.value?.id != viewerId) return null
                if (ans is JSONObject) {
                    val hasContent = (ans.optJSONArray("like")?.length() ?: 0) > 0 || (ans.optJSONArray("videos")?.length() ?: 0) > 0 || ans.optJSONObject("collection") != null
                    if (hasContent || !ans.optBoolean("tmdb", true)) return ans
                }
            }
        }
        val cleanType = type.trim()
        val cleanId = id.trim()
        if ((cleanType != "movie" && cleanType != "series") || !Regex("^tt\\d+$").matches(cleanId)) {
            return JSONObject().put("tmdb", true).put("like", JSONArray()).put("videos", JSONArray())
        }
        val startRules = rulesSnapshot.value
        val startKids = viewer.value?.kids == true || (startRules?.kidsAge ?: 0) > 0
        val startMaxAge = startRules?.kidsAge?.takeIf { it > 0 }
        val startAllowAdult = !startKids && startMaxAge == null && startRules?.adultContent == true
        val raw = net.moreLike.moreRaw(
            cleanType,
            cleanId,
            kidsSafe = startKids,
            maxAge = startMaxAge,
            includeAdult = startAllowAdult,
        )
        val afterRules = rulesSnapshot.value
        val afterKids = viewer.value?.kids == true || (afterRules?.kidsAge ?: 0) > 0
        val afterAllowAdult = !afterKids && (afterRules?.kidsAge ?: 0) <= 0 && afterRules?.adultContent == true
        if (viewerId != null && (viewer.value?.id != viewerId || afterKids != startKids || afterAllowAdult != startAllowAdult)) return null
        val videosJson = JSONArray().apply {
            raw.videos.forEach { v ->
                put(JSONObject().put("key", v.key).put("name", v.name).put("type", v.type))
            }
        }
        val rawCol = raw.collection
        if (raw.candidates.isEmpty() && rawCol == null) {
            return JSONObject().put("tmdb", raw.tmdb).put("like", JSONArray()).put("videos", videosJson)
        }
        val rules = rulesSnapshot.value
        val kept = if (raw.candidates.isNotEmpty()) {
            catalogPipeline.filterCandidates(raw.candidates, rules, viewerId, { it.type }, { it.id })
        } else {
            emptyList()
        }
        val visibleCol = if (rawCol != null) {
            val keptCol = catalogPipeline.filterCandidates(rawCol.items, rules, viewerId, { it.type }, { it.id })
            com.notdxbi.dxbi.tv.phone.net.VeraCollectionRules.filterCollectionForViewer(
                rawCol,
                keptCol.mapTo(HashSet()) { "${it.type}:${it.id}" },
            )
        } else {
            null
        }
        if (viewerId != null && (viewer.value?.id != viewerId || (viewer.value?.kids == true) != startKids)) return null
        val disjointKept = com.notdxbi.dxbi.tv.phone.net.VeraCollectionRules.excludeFromMoreLike(visibleCol, cleanId, kept) { it.id }
        val marksObj = if (viewerId != null && disjointKept.isNotEmpty() && engine.ready.value) {
            (withTimeoutOrNull(3_000) {
                veraCallForViewer(viewerId, "phone.veraSearchMarks", JSONArray(disjointKept.map { it.id }))
            } as? JSONObject)?.optJSONObject("marks")
        } else null
        if (viewerId != null && (viewer.value?.id != viewerId || (viewer.value?.kids == true) != startKids)) return null

        val unwatched = disjointKept.filter { marksObj?.optJSONObject(it.id)?.optBoolean("watched") != true }
        val watched = disjointKept.filter { marksObj?.optJSONObject(it.id)?.optBoolean("watched") == true }
        val counts = HashMap<String, Int>()
        val first = ArrayList<VeraMoreLikeEngine.MoreLikeCandidate>()
        val later = ArrayList<VeraMoreLikeEngine.MoreLikeCandidate>()
        for (c in unwatched) {
            if (c.own.any { (counts[it] ?: 0) >= 4 }) {
                later.add(c)
            } else {
                c.own.forEach { g -> counts[g] = (counts[g] ?: 0) + 1 }
                first.add(c)
            }
        }
        val likeArr = JSONArray()
        (first + later + watched).take(20).forEach { c ->
            likeArr.put(
                JSONObject()
                    .put("id", c.id)
                    .put("type", c.type)
                    .put("name", c.name)
                    .put("poster", c.poster)
                    .put("year", c.year ?: JSONObject.NULL),
            )
        }
        val result = JSONObject().put("tmdb", raw.tmdb).put("like", likeArr).put("videos", videosJson)
        if (visibleCol != null) {
            val colItems = JSONArray()
            visibleCol.items.forEach { item ->
                colItems.put(
                    JSONObject()
                        .put("id", item.id)
                        .put("type", item.type)
                        .put("name", item.name)
                        .put("poster", item.poster ?: JSONObject.NULL)
                        .put("year", item.year ?: JSONObject.NULL)
                        .put("releaseDate", item.releaseDate ?: JSONObject.NULL)
                        .put("current", item.current)
                        .put("upcoming", item.upcoming),
                )
            }
            result.put("collection", JSONObject().put("name", visibleCol.name).put("items", colItems))
        }
        return result
    }

    /** Whether Settings and Addons need the PIN; null when Vera didn't answer (they then stay closed) */
    suspend fun veraLocked(): Boolean? = dx("phone.veraLocked") as? Boolean

    suspend fun veraUnlock(pin: String?): JSONObject? = dx("phone.veraUnlock", pin) as? JSONObject

    // ---------------------------------------------------------------------------------------------
    // Vera (REV 123): Share your setup (vera/share.js; the screens are ui/VeraShare.kt)

    /** What Profile's Share your setup row says (VeraShareParts.note), from the page's last answer */
    val veraShareNote = MutableStateFlow<String?>(null)
    private val veraShareOpen = Channel<Unit>(Channel.CONFLATED)

    fun veraShareOpened() { veraShareOpen.trySend(Unit) }

    /** phone.veraShare<method>: its answer, { error, reason } when it couldn't, null when the page didn't answer */
    suspend fun veraShare(method: String, vararg args: Any?): JSONObject? = dx("phone.veraShare$method", *args) as? JSONObject

    /** After someone's setup came in: the addons, Home's rows and the settings as they are now */
    fun veraAfterShare() {
        engine.resendSideChannels()
        veraRefreshLayoutQuiet()
        veraPullRefresh()
    }

    // As Vera opens, and every 30 minutes while it runs: someone's changes come in when they keep this account up to date,
    // a stopped share's addons come off, and this account's changes go up to those it keeps up to date
    private val veraShareWatch = scope.launch {
        engine.ready.first { it }
        account.map { it?.signedIn to it?.accountKey }.distinctUntilChanged().collectLatest { (signedIn, _) ->
            veraShareNote.value = null
            if (signedIn != true) return@collectLatest
            delay(8_000)
            while (true) {
                veraShareOpen.tryReceive()
                if ((dx("phone.veraShareSync") as? JSONObject)?.optBoolean("changed") == true) veraAfterShare()
                withTimeoutOrNull(30 * 60_000L) { veraShareOpen.receive() }
            }
        }
    }
}

/** The mood rows while the page is still building them: each one's new titles, and the ones not built yet as they were */
internal fun veraMoodRowsSoFar(shown: List<Stremio.VeraMoodRow>, built: List<Stremio.VeraMoodRow>): List<Stremio.VeraMoodRow> {
    val new = built.associateBy { it.id }
    val old = shown.mapTo(HashSet()) { it.id }
    return shown.map { new[it.id] ?: it } + built.filter { it.id !in old }
}
