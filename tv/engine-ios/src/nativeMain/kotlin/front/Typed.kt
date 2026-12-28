package front

import com.notdxbi.dxbi.tv.phone.Row
import com.notdxbi.dxbi.tv.phone.SearchRequest
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.net.AgeState
import com.notdxbi.dxbi.tv.phone.net.RulesSnapshot
import com.notdxbi.dxbi.tv.phone.net.VeraSeriesMergeClient
import com.notdxbi.dxbi.tv.phone.net.verdict
import com.notdxbi.dxbi.tv.phone.objects
import com.notdxbi.dxbi.tv.phone.strings
import com.notdxbi.dxbi.tv.phone.text
import com.notdxbi.dxbi.tv.phone.ui.search.SearchAnswer
import com.notdxbi.dxbi.tv.phone.ui.search.SearchCloseTo
import com.notdxbi.dxbi.tv.phone.ui.search.TypedFilters
import com.notdxbi.dxbi.tv.phone.ui.search.computeTypedPrefixNarrowing
import com.notdxbi.dxbi.tv.phone.ui.search.copySearch
import com.notdxbi.dxbi.tv.phone.ui.search.searchAiKeys
import com.notdxbi.dxbi.tv.phone.ui.search.searchAiPending
import com.notdxbi.dxbi.tv.phone.ui.search.searchBest
import com.notdxbi.dxbi.tv.phone.ui.search.searchGenresOf
import com.notdxbi.dxbi.tv.phone.ui.search.searchLatePending
import com.notdxbi.dxbi.tv.phone.ui.search.searchMatch
import com.notdxbi.dxbi.tv.phone.ui.search.searchMergeSeries
import com.notdxbi.dxbi.tv.phone.ui.search.searchRanked
import com.notdxbi.dxbi.tv.phone.ui.search.searchRating
import com.notdxbi.dxbi.tv.phone.ui.search.searchTops
import com.notdxbi.dxbi.tv.phone.ui.search.searchTyped
import com.notdxbi.dxbi.tv.phone.ui.search.searchWaiting
import com.notdxbi.dxbi.tv.phone.ui.search.searchYear
import com.notdxbi.dxbi.tv.phone.ui.search.typedHero
import com.notdxbi.dxbi.tv.phone.ui.search.veraAddonNotice
import com.notdxbi.dxbi.tv.phone.ui.search.veraNoticeLine
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlin.concurrent.Volatile
import kotlin.time.TimeSource
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import standin.locked

// Typed words (ios/Dxbi/Shared/SharedSearch.swift). Android has the same steps in VeraSearchTyped.kt, where they're drawn

private fun keyOf(t: Title) = t.type + ":" + t.id

/** What one viewer's searches leave for the next: TMDB's details by title, who has watched what, and the last ranked list */
internal class TypedKept(val viewer: String) {
    @Volatile var details: Map<String, JSONObject?> = emptyMap()
    @Volatile var marks: Map<String, JSONObject> = emptyMap()
    /** The words as typed, and what was found for them */
    @Volatile var last: Pair<String, List<Title>>? = null
    /** Marked watched or not here, by title: what was found before that has the old mark */
    val told = ConcurrentHashMap<String, Told>()

    class Told(val on: Boolean, private val at: TimeSource.Monotonic.ValueTimeMark = TimeSource.Monotonic.markNow()) {
        /** The account's own list can still have the old mark a moment after it was saved */
        val fresh: Boolean get() = at.elapsedNow().inWholeMilliseconds < 10_000
    }

    /** What the account's list says now goes for all that was marked before it was asked, unless that was only just */
    fun read(by: Map<String, JSONObject>) {
        marks = by
        for ((id, told) in this.told.toList()) if (!told.fresh) this.told.remove(id)
    }

    fun watched(id: String, saved: Boolean): Boolean = told[id]?.on ?: saved
}

/** Whether who's watching may see a title by the rules of [now]. Null: they're a Kids profile and its age isn't known */
internal fun Front.mayShow(type: String, id: String, now: RulesSnapshot? = rules.value): Boolean? {
    if (now == null) return false
    val kids = now.kidsAge > 0
    return verdict(
        now, null, type, id,
        if (kids) net.ageLookup.known(type, id) else AgeState.Unknown, if (kids) net.ageLookup.knownGenres(type, id) else null,
    )
}

private fun Front.shown(t: Title) = (!t.adult || rules.value?.adultContent == true) && mayShow(t.type, t.id) == true

/**
 * One search, from the words until every answer is in. All that changes, changes in [run]'s own loop: the lookups beside it
 * hand it what they found, so nothing here is written from two sides.
 */
internal class TypedSearch(
    private val front: Front, private val who: String, typed: String, private val again: Boolean, private val aiLists: Boolean,
    private val kept: TypedKept, private val each: (Any) -> Unit,
) {
    private val query = typed.trim()
    private val policy = front.pipeline.SearchPolicy()
    private val request = SearchRequest(UUID.randomUUID().toString(), "$who|$query", query, who)
    private val said = Channel<() -> Unit>(Channel.UNLIMITED)
    private val doing = HashMap<String, Job>()
    private var going = 0

    private var rows: List<Row>? = null
    private var settled = emptyList<Title>() to emptyList<Title>()
    private var settledAt: TimeSource.Monotonic.ValueTimeMark? = null
    private var merges = 0
    private var facts = "idle"
    private var factsFor = ""
    private var last = ""
    /** The rules that what's found has been looked at with */
    private var followed = front.rules.value

    private var rawShown: List<Any?>? = null
    private var ranked = emptyList<Title>()
    private var exact = emptyList<Title>()
    private val asked = HashMap<String, String>()

    suspend fun run() = coroutineScope {
        policy.requestFlow.value = request
        policy.rawRequest = request
        val beside = launch {
            launch { policy.stateFlow.filterNotNull().collect { said.send { } } }
            launch { front.rules.drop(1).collect { said.send { } } }
            launch { delay(policy.lateThresholdMs); policy.markLate(request, who) }
        }
        doing("search", 0) {
            // (quick typing: the next letter calls this off before anyone was asked)
            delay(TYPING_MS)
            val addons = front.addons()
            val ages = ConcurrentHashMap.newKeySet<String>()
            coroutineScope {
                val allowAdult = front.rules.value?.let { it.viewerId == who && it.adultContent && it.kidsAge <= 0 } == true
                front.net.addons.searchCatalogs(addons, query, ai = aiLists, allowAdult = allowAdult) { found, errors ->
                    locked(policy.emitLock) { policy.rawRows = found; policy.rawErrors = errors }
                    policy.emitSearch(request, who, found, ages, this)
                }
            }
        }
        while (true) {
            followRules()
            look()
            var next = said.tryReceive().getOrNull() ?: if (going > 0) said.receive() else if (followedAll()) break else continue
            while (true) {
                next()
                next = said.tryReceive().getOrNull() ?: break
            }
        }
        beside.cancel()
    }

    private fun followedAll() = front.rules.value.let { it == null || it === followed }

    /** One change after the other: calling off the first's look at the ages can leave the second without them */
    private fun CoroutineScope.followRules() {
        if (followedAll() || doing["ages"]?.isActive == true) return
        val now = front.rules.value ?: return
        followed = now
        doing("ages", 0) { policy.onRulesChanged(now, { false }, this) }
    }

    /** Works beside the loop as the only one of its [name] */
    private fun CoroutineScope.doing(name: String, waitMs: Long, block: suspend CoroutineScope.() -> Unit) {
        doing[name]?.cancel()
        going++
        val job = launch {
            delay(waitMs)
            front.guarded("search $name") { block() }
        }
        doing[name] = job
        job.invokeOnCompletion { said.trySend { going-- } }
    }

    /** Once for each [of] */
    private fun once(name: String, of: String): Boolean = asked.put(name, of) != of

    private fun CoroutineScope.look() {
        rows = policy.stateFlow.value?.let { Row.list(it) }
        val now = rows.orEmpty()
        val searching = rows == null || searchWaiting(now)
        val live = searchRanked(now, query).let { it to searchTops(it, query) }
        settle(live, searching)
        val raw = if (!searching) live else settled.takeIf { it.first.isNotEmpty() }
            ?: kept.last?.let { (words, titles) -> computeTypedPrefixNarrowing(query, words, titles.filter(front::shown)) } ?: settled

        val shown = listOf(raw.first, raw.second, merges, front.rules.value)
        if (rawShown != shown) {
            rawShown = shown
            // (a longer show this viewer may not see, or not as far as is known, doesn't take its season's place)
            searchMergeSeries(
                raw.first.filter(front::shown), raw.second.filter(front::shown),
                { id -> front.net.seriesMerge.verdict(id)?.takeIf { front.mayShow("series", it.parentId) == true } }, { front.net.seriesMerge.parentName(it) },
            ).let { (all, tops) -> ranked = all; exact = tops }
        }
        val key = ranked.joinToString(",") { keyOf(it) }
        if (!searching) lookUpSeries(raw.first)
        if (rows != null && ranked.isNotEmpty() && once("marks", "$key|$searching")) lookUpMarks(ranked, if (searching) 700 else 250)
        if (ranked.isNotEmpty() && once("facts", "$key|$searching")) lookUpFacts(key, ranked, if (searching) 300 else 80)
        say(now, searching, key)
    }

    /** While addons are still answering the list changes at most every 300 ms, the first time after 100 ms */
    private fun CoroutineScope.settle(live: Pair<List<Title>, List<Title>>, searching: Boolean) {
        if (settled == live) return
        if (searching) {
            val since = settledAt ?: TimeSource.Monotonic.markNow().also { settledAt = it }
            val left = (if (settled.first.isEmpty()) 100L else 300L) - since.elapsedNow().inWholeMilliseconds
            if (left > 0) {
                if (doing["settle"]?.isActive != true) doing("settle", left) { }
                return
            }
        }
        settled = live
        settledAt = TimeSource.Monotonic.markNow()
        if (query.length >= 2 && live.first.isNotEmpty()) kept.last = query.lowercase() to live.first
    }

    private fun CoroutineScope.lookUpSeries(titles: List<Title>) {
        val merge = front.net.seriesMerge
        val series = titles.filter { it.type == "series" }
        val ids = series.map { it.id }.filter { it.startsWith("tt") }.distinct().take(VeraSeriesMergeClient.Limits().candidates)
        if (!once("merge", ids.joinToString(",")) || ids.isEmpty()) return
        doing("merge", 350) {
            val addons = withTimeoutOrNull(5_000) { front.addons() } ?: return@doing
            fun known() = ids.map { merge.verdict(it)?.parentId to merge.parentName(it) }
            var shown = known()
            merge.lookUpForSearch(
                addons, series.map { VeraSeriesMergeClient.Nearby(it.id, it.name, searchYear(it)) },
                onPass = { known().let { if (it != shown) { shown = it; said.trySend { merges++ } } } },
                onError = { _, e -> front.log("search merge", e) },
            )
        }
    }

    /** (the page can still be reading the account's own list: it's asked for a while) */
    private fun CoroutineScope.lookUpMarks(titles: List<Title>, waitMs: Long) = doing("marks", waitMs) {
        val ids = JSONArray(titles.map { it.id })
        repeat(75) { n ->
            if (n > 0) delay(1000)
            val answer = front.page(who, "phone.veraSearchMarks", ids) as? JSONObject ?: return@doing
            if (answer.optBoolean("loading")) return@repeat
            val marks = answer.optJSONObject("marks") ?: JSONObject()
            val by = marks.keys().asSequence().toList().mapNotNull { id -> marks.optJSONObject(id)?.let { id to it } }.toMap()
            said.trySend { kept.read(by) }
            return@doing
        }
    }

    private fun CoroutineScope.lookUpFacts(key: String, titles: List<Title>, waitMs: Long) {
        if (factsFor == key && facts in setOf("done", "partial", "failed")) return
        doing("facts", waitMs) {
            val missing = titles.filter { it.id.startsWith("tt") && !kept.details.containsKey(it.id) }
            if (missing.isEmpty()) {
                said.trySend { if (facts == "loading" || facts == "idle") facts = "done"; factsFor = key }
                return@doing
            }
            said.trySend { facts = "loading" }
            val sum = front.net.tmdb.enrichSearch(missing.map { it.type to it.id }) { batch -> said.trySend { kept.details += batch } }
            said.trySend {
                facts = when {
                    !sum.tmdb -> "off"
                    sum.failed == 0 -> "done"
                    sum.failed < sum.total -> "partial"
                    else -> "failed"
                }
                if (sum.tmdb) factsFor = key
            }
        }
    }

    private fun say(now: List<Row>, searching: Boolean, key: String) {
        val view = if (rows == null) SearchAnswer.View.Loading else SearchAnswer.classify(SearchAnswer.sources(now), false, again)
        val state = when {
            ranked.isNotEmpty() -> "results"
            searching || view == SearchAnswer.View.Loading -> "loading"
            view == SearchAnswer.View.AllFailed -> "failed"
            else -> "empty"
        }
        val notices = now.count { r -> r.items.any(::veraAddonNotice) }
        val shownKeys = ranked.mapTo(HashSet(), ::keyOf)
        val answer = json(
            "words" to query,
            "state" to state,
            "titles" to ranked.map { foundJson(it, kept) },
            "waiting" to (searching || searchLatePending(now) || searchAiPending(now)),
            // (only an addon's AI list is still looking, which can take 20 seconds: the rest is all there)
            "aiWaiting" to (!searching && !searchLatePending(now) && searchAiPending(now)),
            "missed" to if (again && view == SearchAnswer.View.PartialFailed) SearchAnswer.missedLine(now) else null,
            "notice" to if (notices > 0) veraNoticeLine(notices) else null,
            "noAddons" to (rows != null && now.isEmpty() && !searching),
            "noneMatch" to (!searching && !searchLatePending(now) && ranked.isNotEmpty() && ranked.none { searchMatch(it.searchName, query) < 4 }),
            "facts" to when {
                facts == "off" || ranked.isEmpty() -> "none"
                factsFor == key -> facts
                else -> "loading"
            },
            // (for searchPage, which gets this back: also whose it is)
            "viewer" to who,
            "exact" to exact.map(::keyOf),
            "ai" to searchAiKeys(now).filter { it in shownKeys },
        )
        val text = answer.toString()
        if (text == last) return
        last = text
        each(answer)
    }

    private companion object {
        /** Between two letters: nobody is asked for words that are on their way to others */
        const val TYPING_MS = 250L
    }
}

/** A found title, with what [searchPage] needs of it later: `found` is TMDB's details, `match` the name it's ranked by */
private fun foundJson(t: Title, kept: TypedKept): JSONObject {
    val o = titleJson(t)
    val details = kept.details
    val mark = kept.marks[t.id]
    if (kept.watched(t.id, mark?.optBoolean("watched") == true)) o.put("watched", true)
    if (mark?.optBoolean("inList") == true) o.put("inLibrary", true)
    t.veraLabel?.let { o.put("label", it) }
    t.veraOpenVideoId?.let { o.put("openVideoId", it) }
    t.veraMatchName?.let { o.put("match", it) }
    searchRating(t, details)?.let { o.put("rating", it) }
    searchGenresOf(t, details).takeIf { it.isNotEmpty() }?.let { o.put("tmdbGenres", JSONArray(it)) }
    details[t.id]?.let { o.put("found", it) }
    return o
}

internal suspend fun Front.closeTo(o: JSONObject): List<JSONObject> {
    val who = viewer()
    val near = SearchCloseTo.find(o.optString("words")) { net.catalog.fetchNear(it, kidsSafe = kids) }
    return pipeline.filterCandidates(near, rules.value, who, { it.type }, { it.id }).map(::titleJson)
}

/** As Android's rememberTypedPage. What was found can be from a while ago: nothing of it for another viewer, or that's hidden by now */
internal fun Front.searchPage(o: JSONObject): JSONObject? {
    val found = o.optJSONObject("found") ?: JSONObject()
    if (found.optString("viewer") != viewerId) return null
    val c = o.optJSONObject("choices") ?: JSONObject()
    // (what was marked watched or not since it was found counts too)
    val since = browsing.typedOf(found.optString("viewer"))
    val given = found.optJSONArray("titles").objects().map { g ->
        val was = g.optBoolean("watched")
        val now = since.watched(g.optString("id"), was)
        if (now == was) g else g.copySearch().put("watched", now)
    }
    val byKey = LinkedHashMap<String, Pair<Title, JSONObject>>()
    for (g in given) Title.from(g).copy(veraLabel = g.text("label"), veraOpenVideoId = g.text("openVideoId"), veraMatchName = g.text("match")).let { byKey[keyOf(it)] = it to g }
    byKey.values.map { it.first }.filterNot(::shown).forEach { byKey.remove(keyOf(it)) }
    val ranked = byKey.values.map { it.first }
    val details = byKey.values.associate { (t, g) -> t.id to g.optJSONObject("found") }
    val marks = byKey.values.associate { (t, g) -> t.id to g }
    val query = found.optString("words")
    val genres = c.optJSONObject("genres")
    val f = TypedFilters(
        type = c.optString("type", "all"), sort = c.optString("sort", "best"),
        decades = c.optJSONArray("decades")?.let { a -> (0 until a.length()).mapTo(HashSet()) { a.optInt(it) } }.orEmpty(),
        genres = genres?.keys()?.asSequence()?.associateWith { genres.optInt(it) }.orEmpty(),
        rating = c.optInt("rating"), hideWatched = c.optBoolean("hideWatched"), reverse = c.optBoolean("reverse"),
    )
    val best = f.sort == "best" && found.optString("facts") in setOf("done", "partial", "failed")
    val inOrder = searchTyped(ranked, f, details, marks)
    val kept = if (best) searchBest(inOrder, query, details, found.optJSONArray("ai").strings().toSet()) else inOrder
    val exact = found.optJSONArray("exact").strings().mapNotNull { byKey[it]?.first }
    val hero = typedHero(kept, exact, best, query, details)
    val counts = searchTyped(ranked, f, details, marks, ignore = "genres").flatMap { searchGenresOf(it, details) }.groupingBy { it }.eachCount()
    fun of(t: Title) = byKey.getValue(keyOf(t)).second
    return json(
        "top" to hero?.let(::of),
        "titles" to kept.filter { t -> hero == null || keyOf(t) != keyOf(hero) }.map(::of),
        "hiddenWatched" to if (f.hideWatched) searchTyped(ranked, f.copy(hideWatched = false), details, marks).size - kept.size else 0,
        "genres" to counts.entries.map { it.key to it.value }.sortedWith(compareBy({ -it.second }, { it.first })).map { json("name" to it.first, "count" to it.second) },
    )
}
