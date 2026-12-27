package com.notdxbi.dxbi.tv.tvui.search

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.util.Log
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.notdxbi.dxbi.tv.phone.Row
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.net.veraNet
import com.notdxbi.dxbi.tv.phone.net.VeraSeriesMergeClient
import com.notdxbi.dxbi.tv.phone.net.VeraTmdbClient
import com.notdxbi.dxbi.tv.phone.objects
import com.notdxbi.dxbi.tv.phone.ui.search.SearchAnswer
import com.notdxbi.dxbi.tv.phone.ui.search.SearchCloseTo
import com.notdxbi.dxbi.tv.phone.ui.search.SearchTypedKept
import com.notdxbi.dxbi.tv.phone.ui.search.VeraBrandSpec
import com.notdxbi.dxbi.tv.phone.ui.search.VeraFirstSeen
import com.notdxbi.dxbi.tv.phone.ui.search.VeraMoodSpec
import com.notdxbi.dxbi.tv.phone.ui.search.VeraRecent
import com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchFocus
import com.notdxbi.dxbi.tv.phone.ui.search.computeTypedPrefixNarrowing
import com.notdxbi.dxbi.tv.phone.ui.search.searchAiKeys
import com.notdxbi.dxbi.tv.phone.ui.search.searchLatePending
import com.notdxbi.dxbi.tv.phone.ui.search.searchMatch
import com.notdxbi.dxbi.tv.phone.ui.search.searchMergeSeries
import com.notdxbi.dxbi.tv.phone.ui.search.searchWaiting
import com.notdxbi.dxbi.tv.phone.ui.search.searchWithoutAdult
import com.notdxbi.dxbi.tv.phone.ui.search.searchYear
import com.notdxbi.dxbi.tv.phone.ui.search.veraBrandSpecs
import com.notdxbi.dxbi.tv.phone.ui.search.veraOrderedMoodSpecs
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean

/** Debounce after the last key before asking addons (LANES.md: 300 ms). */
internal const val TV_SEARCH_DEBOUNCE_MS = 300L

/** Max time a search stays in Loading with zero hits before falling through to the failed card. */
internal const val TV_SEARCH_TIMEOUT_MS = 15_000L

@Stable
internal class TvSearchData(
    val viewerId: String?,
    val kids: Boolean,
    val trimmed: String,
    val phase: TvSearchPhase,
    val top: Title?,
    val topFacts: TvSearchTopFacts?,
    val moreMatches: List<Title>,
    val people: List<JSONObject>,
    val closeTo: List<Title>,
    val noneMatch: Boolean,
    val noSearchAddons: Boolean,
    val missedLine: String?,
    val offline: Boolean,
    val marks: Map<String, JSONObject>,
    val progress: Map<String, Float>,
    val recent: List<VeraRecent.Entry>,
    val moods: List<VeraMoodSpec>,
    val genres: List<TvSearchGenre>,
    val brands: List<VeraBrandSpec>,
    val onRetry: () -> Unit,
    val onRecordRecent: (Title) -> Unit,
    val onRemoveRecent: (String) -> Unit,
)

/**
 * Search data pipeline for native TV Search, sharing the phone's exact ranking, `SearchAnswer`, series merge,
 * TMDB enrichment, watched marks, and `SearchCloseTo` rules so TV matches the phone's first 10 results.
 */
@Composable
internal fun rememberTvSearchData(
    stremio: Stremio,
    query: String,
    immediateSeq: Int,
    gone: List<String>,
): TvSearchData {
    val context = LocalContext.current
    val appContext = context.applicationContext
    val viewer by stremio.viewer.collectAsState()
    val viewerId = viewer?.id
    val kids = viewer?.kids == true
    val trimmed = query.trim()

    // Idle discovery data: recent, moods (adult only), genres, brands (kidsSafe in Kids)
    var recent by remember(viewerId) { mutableStateOf(VeraRecent.list(appContext, viewerId)) }
    var moodsState by remember(viewerId) {
        VeraFirstSeen.restore(appContext, viewerId)
        mutableStateOf(VeraFirstSeen.moods(viewerId))
    }
    var configGenres by remember(viewerId) {
        mutableStateOf(VeraFirstSeen.genres(viewerId, "movie"))
    }

    LaunchedEffect(viewerId, kids) {
        if (viewerId == null) return@LaunchedEffect
        if (!kids) {
            try {
                val ms = stremio.veraCallForViewer(viewerId, "phone.veraMoodsState") as? JSONObject
                if (ms != null && stremio.viewer.value?.id == viewerId) {
                    VeraFirstSeen.moods(viewerId, ms)
                    moodsState = ms
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Built-in fallback moods remain available.
            }
        }
        try {
            val cfg = stremio.veraCallForViewer(viewerId, "phone.veraSearchConfig", "movie") as? JSONObject
            if (cfg != null && stremio.viewer.value?.id == viewerId) {
                VeraFirstSeen.config(viewerId, "movie", cfg)
                configGenres = cfg.optJSONArray("genres").objects()
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Curated fallback genres remain available.
        }
    }

    val moods = remember(kids, moodsState) {
        tvSearchIdleMoods(kids, veraOrderedMoodSpecs(kids = false, state = moodsState))
    }
    val genres = remember(configGenres, kids) { tvSearchGenres(configGenres, kids) }
    val brands = remember(kids) { veraBrandSpecs("all", kids) }

    // Typed search execution (300 ms debounce while typing; immediate when triggered by Recent chip / voice)
    var lastImmediate by remember(viewerId) { mutableIntStateOf(immediateSeq) }
    LaunchedEffect(viewerId, trimmed, immediateSeq) {
        if (trimmed.length < 2) return@LaunchedEffect
        val instant = immediateSeq != lastImmediate
        lastImmediate = immediateSeq
        if (!instant && VeraSearchFocus.kept(stremio, trimmed)) return@LaunchedEffect
        if (!instant) delay(TV_SEARCH_DEBOUNCE_MS)
        if (stremio.viewer.value?.id != viewerId) return@LaunchedEffect
        if (!VeraSearchFocus.kept(stremio, trimmed)) VeraSearchFocus.search(stremio, trimmed)
    }

    // Collect Stremio search stream & SearchAnswer state machine
    val searchAnswer by stremio.search.collectAsState()
    val searchedNow = searchAnswer?.first
    val resultsCurrent = trimmed.length >= 2 && searchedNow == VeraSearchFocus.keyOf(viewerId, trimmed)
    val results = if (resultsCurrent) searchAnswer?.second.orEmpty() else emptyList()

    val typedKept = remember(viewerId) { SearchTypedKept.of(viewerId) }
    var marks by typedKept.marks
    var details by typedKept.details
    var detailsState by typedKept.detailsState
    var detailsFor by typedKept.detailsFor

    var answer by remember(viewerId) { mutableStateOf(SearchAnswer.start) }
    var stale by remember(viewerId) { mutableStateOf<List<Row>?>(null) }
    var reload by remember(viewerId) { mutableIntStateOf(0) }
    var timedOut by remember(viewerId) { mutableStateOf(false) }

    LaunchedEffect(viewerId, trimmed) {
        answer = SearchAnswer.query(answer)
        stale = null
        timedOut = false
    }

    // Loading timeout: if a search stays stuck in Loading for 15 s (e.g. offline/blocked sockets), show the failed card.
    LaunchedEffect(viewerId, trimmed, reload, immediateSeq) {
        timedOut = false
        if (trimmed.length < 2) return@LaunchedEffect
        delay(TV_SEARCH_TIMEOUT_MS)
        if (stremio.viewer.value?.id == viewerId) timedOut = true
    }

    val rawRows = searchAnswer?.second
    val answerView = if (!resultsCurrent || (stale != null && rawRows === stale)) {
        SearchAnswer.View.Loading
    } else {
        SearchAnswer.classify(SearchAnswer.sources(results), false, answer.recovering)
    }
    val effectiveAnswer = tvSearchEffectiveAnswer(answerView, timedOut)

    fun recover() {
        if (trimmed.length < 2 || !SearchAnswer.failed(effectiveAnswer)) return
        timedOut = false
        answer = SearchAnswer.retry(answer.copy(view = effectiveAnswer))
        stale = rawRows
        reload++
        VeraSearchFocus.search(stremio, trimmed)
    }
    val recoverNow by rememberUpdatedState { recover() }

    // Offline detection + automatic retry on reconnect whenever the failed card is shown
    var onlineNow by remember(effectiveAnswer, trimmed, reload) { mutableStateOf(isNetworkOnline(appContext)) }
    val searchFailed = trimmed.length >= 2 && SearchAnswer.watchesOnline(effectiveAnswer)
    DisposableEffect(searchFailed, trimmed, viewerId, reload) {
        val cm = appContext.getSystemService(ConnectivityManager::class.java)
        if (!searchFailed || cm == null) return@DisposableEffect onDispose {}
        val asked = trimmed
        val main = Handler(Looper.getMainLooper())
        val disposed = AtomicBoolean(false)
        val seenOffline = AtomicBoolean(!isNetworkOnline(appContext))
        val fired = AtomicBoolean(false)
        val hasValidNet = AtomicBoolean(isNetworkOnline(appContext))
        val blocked = AtomicBoolean(false)
        val pendingRecover = Runnable {
            if (disposed.get()) return@Runnable
            val usable = !blocked.get() && hasValidNet.get() && isNetworkOnline(appContext)
            onlineNow = usable
            if (usable && seenOffline.get() && fired.compareAndSet(false, true)) {
                if (stremio.viewer.value?.id == viewerId && trimmed == asked) recoverNow()
            }
        }
        fun scheduleCheck() {
            main.removeCallbacks(pendingRecover)
            // Coalesce initial callback burst (onAvailable -> onCapabilitiesChanged -> onBlockedStatusChanged)
            main.postDelayed(pendingRecover, 250L)
        }
        fun markDisconnected() {
            seenOffline.set(true)
            main.removeCallbacks(pendingRecover)
            main.post { if (!disposed.get()) onlineNow = false }
        }
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                val caps = runCatching { cm.getNetworkCapabilities(network) }.getOrNull()
                if (caps != null && isCapsOnline(caps)) {
                    hasValidNet.set(true)
                    scheduleCheck()
                }
            }
            override fun onLost(network: Network) {
                hasValidNet.set(false)
                markDisconnected()
            }
            override fun onUnavailable() {
                hasValidNet.set(false)
                markDisconnected()
            }
            override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
                if (isCapsOnline(caps)) {
                    hasValidNet.set(true)
                    scheduleCheck()
                } else {
                    hasValidNet.set(false)
                    markDisconnected()
                }
            }
            override fun onBlockedStatusChanged(network: Network, isBlocked: Boolean) {
                blocked.set(isBlocked)
                if (isBlocked) {
                    markDisconnected()
                } else {
                    val caps = runCatching { cm.getNetworkCapabilities(network) }.getOrNull()
                    if (caps != null && isCapsOnline(caps)) hasValidNet.set(true)
                    scheduleCheck()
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
    val offline = !onlineNow

    // Prefix narrowing + settling buffer (matches phone VeraSearchTyped.kt)
    var prevRankedQuery by remember(viewerId) { mutableStateOf<String?>(null) }
    var prevRankedTitles by remember(viewerId) { mutableStateOf<List<Title>>(emptyList()) }

    val (liveRanked, liveExact) = remember(results, trimmed) {
        if (trimmed.length >= 2) tvSearchRankRows(results, trimmed) else emptyList<Title>() to emptyList()
    }
    val liveSearching = trimmed.length >= 2 && (!resultsCurrent || searchWaiting(results))
    val resultsFor = searchedNow.orEmpty().takeIf { resultsCurrent }.orEmpty()
    var settledResults by remember(resultsFor) { mutableStateOf(emptyList<Title>() to emptyList<Title>()) }
    var settledAt by remember(resultsFor) { mutableStateOf<Long?>(null) }

    LaunchedEffect(liveRanked, liveExact, liveSearching, resultsFor) {
        if (trimmed.length < 2) return@LaunchedEffect
        val next = liveRanked to liveExact
        if (settledResults == next) return@LaunchedEffect
        if (liveSearching) {
            val now = SystemClock.uptimeMillis()
            val since = settledAt ?: now.also { settledAt = it }
            val wait = (if (settledResults.first.isEmpty()) 100L else 300L) - (now - since)
            if (wait > 0) delay(wait)
        }
        settledResults = next
        settledAt = SystemClock.uptimeMillis()
        if (resultsCurrent && next.first.isNotEmpty()) {
            prevRankedQuery = trimmed.lowercase(Locale.ROOT)
            prevRankedTitles = next.first
        }
    }

    // (18+ may have gone off since those were found)
    val adultOn = stremio.veraRules.collectAsState().value?.adultContent == true
    val prefixInstant = remember(trimmed, prevRankedQuery, prevRankedTitles, liveSearching, settledResults, adultOn) {
        if (trimmed.length < 2 || !liveSearching || settledResults.first.isNotEmpty()) null
        else computeTypedPrefixNarrowing(trimmed, prevRankedQuery, searchWithoutAdult(prevRankedTitles, adultOn))
    }
    val settledNow = searchWithoutAdult(settledResults.first, adultOn) to searchWithoutAdult(settledResults.second, adultOn)
    val (rankedRaw, exactRaw) = if (liveSearching) (prefixInstant ?: settledNow) else liveRanked to liveExact

    // Series merge (REV 205, same as phone)
    val seriesMerge = stremio.seriesMerge
    var mergeApplied by remember(viewerId) { mutableIntStateOf(0) }
    val (ranked, exact) = remember(rankedRaw, exactRaw, mergeApplied) {
        searchMergeSeries(rankedRaw, exactRaw, { seriesMerge.verdict(it) }, { seriesMerge.parentName(it) })
    }
    val rankedRawNow by rememberUpdatedState(rankedRaw)
    val mergeIds = if (liveSearching || trimmed.length < 2) "" else rankedRaw.asSequence()
        .filter { it.type == "series" && it.id.startsWith("tt") }
        .map { it.id }.distinct().take(VeraSeriesMergeClient.Limits().candidates).joinToString(",")

    LaunchedEffect(mergeIds, viewerId) {
        if (mergeIds.isEmpty()) return@LaunchedEffect
        delay(350)
        val ids = mergeIds.split(",")
        val addons = withTimeoutOrNull(5_000) { stremio.settledAddons() } ?: return@LaunchedEffect
        fun known() = ids.joinToString(",") { "${seriesMerge.verdict(it)?.parentId}|${seriesMerge.parentName(it)}" }
        var shown = known()
        val nearby = rankedRawNow.filter { it.type == "series" }.map {
            VeraSeriesMergeClient.Nearby(it.id, it.name, searchYear(it))
        }
        seriesMerge.lookUpForSearch(
            addons, nearby,
            onPass = {
                val now = known()
                if (now != shown && stremio.viewer.value?.id == viewerId) {
                    shown = now
                    mergeApplied++
                }
            },
            onError = { id, e -> Log.w("VeraTvSearch", "series merge lookup failed for $id: ${e.message}") },
        )
    }

    // TMDB enrichment (for searchBest parity + Top Hit genres/rating)
    val rankedKey = remember(ranked) { ranked.joinToString(",") { "${it.type}:${it.id}" } }
    val typedSearching = results.isEmpty() || searchWaiting(results)

    LaunchedEffect(rankedKey, typedSearching, viewerId, reload) {
        if (ranked.isEmpty() || trimmed.length < 2) return@LaunchedEffect
        delay(if (typedSearching) 300 else 80)
        if (detailsFor == rankedKey && (detailsState == "done" || detailsState == "partial" || detailsState == "failed")) return@LaunchedEffect
        val missing = ranked.filter { it.id.startsWith("tt") && !details.containsKey(it.id) }
        if (missing.isEmpty()) {
            if (detailsState == "loading" || detailsState == "idle") detailsState = "done"
            detailsFor = rankedKey
            return@LaunchedEffect
        }
        detailsState = "loading"
        val collectedLock = Any()
        val collected = HashMap<String, JSONObject?>()
        val summary = try {
            stremio.veraSearchEnrich(missing.map { it.type to it.id }) { batch ->
                synchronized(collectedLock) { collected.putAll(batch) }
                launch { details = details + batch }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w("VeraTvSearch", "search details failed: ${e.message}")
            VeraTmdbClient.EnrichSummary(tmdb = true, failed = missing.size, total = missing.size)
        }
        synchronized(collectedLock) { if (collected.isNotEmpty()) details = details + collected }
        if (!summary.tmdb) {
            detailsState = "off"
            return@LaunchedEffect
        }
        detailsState = when {
            summary.failed == 0 -> "done"
            summary.failed < summary.total -> "partial"
            else -> "failed"
        }
        detailsFor = rankedKey
    }

    // Watched marks
    LaunchedEffect(resultsFor, rankedKey, typedSearching, viewerId, reload) {
        if (resultsFor.isEmpty() || ranked.isEmpty()) return@LaunchedEffect
        delay(if (typedSearching) 700 else 250)
        try {
            val ids = JSONArray(ranked.map { it.id })
            repeat(20) { attempt ->
                if (attempt > 0) delay(1000)
                val ans = stremio.veraCallForViewer(viewerId, "phone.veraSearchMarks", ids) as? JSONObject ?: return@LaunchedEffect
                if (stremio.viewer.value?.id != viewerId) return@LaunchedEffect
                if (!ans.optBoolean("loading")) {
                    val m = ans.optJSONObject("marks")
                    marks = m?.keys()?.asSequence()?.associateWith { m.getJSONObject(it) }.orEmpty()
                    return@LaunchedEffect
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Marks are optional visual badges.
        }
    }

    // People shortcuts (TMDB)
    var people by remember(viewerId, trimmed) { mutableStateOf<List<JSONObject>>(emptyList()) }
    LaunchedEffect(trimmed, viewerId) {
        people = emptyList()
        if (trimmed.length >= 2) {
            delay(TV_SEARCH_DEBOUNCE_MS)
            try {
                val found = stremio.veraSearchShortcuts(trimmed)
                if (stremio.viewer.value?.id == viewerId) people = found
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Title results work without TMDB people shortcuts.
            }
        }
    }

    // Final ranked order via the single pure production entrypoint (shared with TvSearchRulesTest)
    val settled = detailsFor == rankedKey && (detailsState == "done" || detailsState == "partial" || detailsState == "failed")
    val ai = remember(results) { searchAiKeys(results) }
    val goneSet = remember(gone) { gone.toSet() }
    val (ordered, hero) = remember(ranked, exact, settled, details, trimmed, ai, goneSet) {
        tvSearchOrderForDisplay(
            ranked = ranked,
            exact = exact,
            query = trimmed,
            details = details,
            settled = settled,
            aiKeys = ai,
            goneKeys = goneSet,
        )
    }

    val searching = effectiveAnswer == SearchAnswer.View.Loading
    val lateStill = resultsCurrent && !searching && searchLatePending(results)
    val noneMatch = resultsCurrent && !searching && !lateStill && ordered.isNotEmpty() && ordered.none { searchMatch(it.searchName, trimmed) < 4 }

    val phase = tvSearchPhase(
        trimmedLen = trimmed.length,
        hasHits = ordered.isNotEmpty(),
        hasPeople = people.isNotEmpty(),
        searching = searching,
        answer = effectiveAnswer,
    )

    val (top, moreMatches) = remember(ordered, hero, noneMatch) {
        tvSearchSplitTopAndMore(ordered, hero, matching = !noneMatch)
    }

    // Top hit catalog intel for missing synopsis / runtime / IMDb
    var topIntel by remember(top?.id) { mutableStateOf<JSONObject?>(null) }
    LaunchedEffect(top?.id) {
        val t = top ?: return@LaunchedEffect
        topIntel = null
        if (t.id.startsWith("tt") && (t.description.isNullOrBlank() || t.runtime.isNullOrBlank() || t.imdb.isNullOrBlank())) {
            topIntel = try {
                veraNet(appContext).catalog.fetchTitleIntel(t.id)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            }
        }
    }
    val topFacts = remember(top, details, topIntel) {
        top?.let { tvSearchTitleFacts(it, details[it.id], topIntel) }
    }

    // "Close to …" ONLY when nothing was found (LANES.md: "only when nothing was found, as on the phone")
    var closeTo by remember(viewerId, trimmed, phase == TvSearchPhase.EMPTY) { mutableStateOf<List<Title>>(emptyList()) }
    LaunchedEffect(viewerId, trimmed, kids, phase) {
        if (!tvSearchShowCloseTo(phase) || trimmed.length < 2) {
            closeTo = emptyList()
            return@LaunchedEffect
        }
        closeTo = try {
            SearchCloseTo.find(trimmed) { veraNet(appContext).catalog.fetchNear(it, kidsSafe = kids) }
                .filter { "${it.type}:${it.id}" !in goneSet }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            emptyList()
        }
    }

    val continueWatching by stremio.continueWatching.collectAsState()
    val progress = remember(continueWatching) {
        continueWatching.associate { "${it.title.type}:${it.title.id}" to it.progress }
    }

    val missedLine = if (answer.recovering && effectiveAnswer == SearchAnswer.View.PartialFailed) SearchAnswer.missedLine(results) else null
    val noSearchAddons = phase == TvSearchPhase.EMPTY && results.isEmpty() && resultsCurrent

    return TvSearchData(
        viewerId = viewerId,
        kids = kids,
        trimmed = trimmed,
        phase = phase,
        top = top,
        topFacts = topFacts,
        moreMatches = moreMatches,
        people = people,
        closeTo = closeTo,
        noneMatch = noneMatch,
        noSearchAddons = noSearchAddons,
        missedLine = missedLine,
        offline = offline,
        marks = marks,
        progress = progress,
        recent = recent,
        moods = moods,
        genres = genres,
        brands = brands,
        onRetry = { recoverNow() },
        onRecordRecent = { title ->
            if (trimmed.length >= 2) recent = VeraRecent.add(appContext, viewerId, trimmed, title)
            stremio.veraNoteSignal(viewerId, "searchOpen", title.type, title.id, title.name)
        },
        onRemoveRecent = { word ->
            recent = VeraRecent.restore(appContext, viewerId, recent.filterNot { it.query.equals(word, ignoreCase = true) })
        },
    )
}

private fun isCapsOnline(caps: NetworkCapabilities): Boolean =
    caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
        caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)

private fun isNetworkOnline(context: Context): Boolean {
    val cm = context.getSystemService(ConnectivityManager::class.java) ?: return true
    val caps = cm.activeNetwork?.let(cm::getNetworkCapabilities) ?: return false
    return isCapsOnline(caps)
}

private tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}

/** Android TV voice search: checks availability once, asks for `RECORD_AUDIO` only on press, cleans up on dispose. */
@Stable
internal class TvVoiceController(
    val available: Boolean,
    val listening: Boolean,
    val press: () -> Unit,
)

@Composable
internal fun rememberTvVoiceController(
    onResult: (String) -> Unit,
    onMessage: (String) -> Unit,
): TvVoiceController {
    val context = LocalContext.current
    val available = remember(context) {
        runCatching { SpeechRecognizer.isRecognitionAvailable(context) }.getOrDefault(false)
    }
    var listening by remember { mutableStateOf(false) }
    val recognizer = remember { arrayOf<SpeechRecognizer?>(null) }
    val onResultNow by rememberUpdatedState(onResult)
    val onMessageNow by rememberUpdatedState(onMessage)

    fun stop() {
        listening = false
        runCatching { recognizer[0]?.cancel() }
        runCatching { recognizer[0]?.destroy() }
        recognizer[0] = null
    }

    fun start() {
        if (!available) return
        stop()
        val sr = runCatching { SpeechRecognizer.createSpeechRecognizer(context) }.getOrNull()
        if (sr == null) {
            onMessageNow("Voice search isn't available on this TV.")
            return
        }
        recognizer[0] = sr
        sr.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) = Unit
            override fun onBeginningOfSpeech() = Unit
            override fun onRmsChanged(rmsdB: Float) = Unit
            override fun onBufferReceived(buffer: ByteArray?) = Unit
            override fun onEndOfSpeech() {
                listening = false
            }
            override fun onError(error: Int) {
                stop()
                val msg = when (error) {
                    SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "Didn't catch that. Try again."
                    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Microphone permission is needed to speak."
                    else -> "Couldn't use the microphone."
                }
                onMessageNow(msg)
            }
            override fun onResults(results: Bundle?) {
                val spoken = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim().orEmpty()
                stop()
                if (spoken.isNotEmpty()) onResultNow(spoken)
                else onMessageNow("Didn't catch that. Try again.")
            }
            override fun onPartialResults(partialResults: Bundle?) = Unit
            override fun onEvent(eventType: Int, params: Bundle?) = Unit
        })
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
        }
        listening = true
        onMessageNow("Listening…")
        runCatching { sr.startListening(intent) }.onFailure {
            stop()
            onMessageNow("Couldn't use the microphone.")
        }
    }

    val permLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) {
            start()
        } else {
            val activity = context.findActivity()
            val permanentlyDenied = activity != null &&
                !ActivityCompat.shouldShowRequestPermissionRationale(activity, Manifest.permission.RECORD_AUDIO)
            val msg = if (permanentlyDenied) {
                "Microphone is turned off in TV settings → Apps → Vera → Permissions."
            } else {
                "Microphone permission is needed to speak."
            }
            onMessageNow(msg)
        }
    }

    DisposableEffect(Unit) {
        onDispose { stop() }
    }

    return TvVoiceController(
        available = available,
        listening = listening,
        press = {
            if (!available) return@TvVoiceController
            if (listening) {
                stop()
                return@TvVoiceController
            }
            val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
            if (granted) start() else permLauncher.launch(Manifest.permission.RECORD_AUDIO)
        },
    )
}
