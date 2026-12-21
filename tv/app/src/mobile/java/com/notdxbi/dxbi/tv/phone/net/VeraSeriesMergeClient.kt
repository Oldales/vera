package com.notdxbi.dxbi.tv.phone.net

import com.notdxbi.dxbi.tv.ranking.VeraSeriesMerge
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap

/**
 * Series merge (REV 205): finds IMDb series that are really one season of a longer show Cinemeta keeps under one id
 * (Power Rangers Lost Galaxy is season 7 of tt0106064), using only what Vera already asks addons for: the split's
 * and the candidate parent's meta, and at most a few shortened-name searches. The rule itself is the pure
 * [VeraSeriesMerge.judge] (proved in `vera/proofs/SeriesMergeSpec.lean`).
 *
 * Verdicts ("split of X", "not split") stay in memory and in [diskCache] for a long time. "Not split" is only recorded
 * when every step answered: a network failure, a search list that didn't answer or a spent search budget records
 * nothing, so the next look tries again. A look that judged its [MAX_PARENTS_JUDGED] candidates without a match records
 * "not split" for [CAPPED_TTL_MS] only. Display only: nothing here writes to the Stremio account.
 */
class VeraSeriesMergeClient(
    private val diskCache: VeraDiskCache?,
    /** One series' raw meta (null: network failure; empty object: no meta) */
    private val fetchMeta: suspend (List<AddonDescriptor>, String) -> JSONObject?,
    /** Series search results for one query (null: no search list answered) */
    private val search: suspend (List<AddonDescriptor>, String) -> SearchAnswer?,
    /** Another installed addon's name for a parent, when it differs from Cinemeta's ([VeraAddonClient.fetchAltSeriesName]) */
    private val altName: suspend (List<AddonDescriptor>, String, String) -> String? = { _, _, _ -> null },
) {
    sealed class Known {
        data class Split(val verdict: VeraSeriesMerge.Verdict) : Known()
        data object NotSplit : Known()
    }

    /** A series near the one being judged (same search results): a possible parent without another search */
    data class Nearby(val id: String, val name: String, val year: Int?)

    /** Extra shortened-name searches one Search query may still spend (shared by every title it checks) */
    class Budget(var searches: Int)

    /** One shortened-name search: [complete] is false when one of the search lists asked didn't answer */
    data class SearchAnswer(val items: List<JSONObject>, val complete: Boolean)

    private class Parent(val splits: MutableSet<String>, @Volatile var name: String?)

    private val known = ConcurrentHashMap<String, Known>()
    private val parents = ConcurrentHashMap<String, Parent>()
    /** One id's lock and how many looks hold or wait for it; [users] changes only inside `locks.compute` (REV 206) */
    private class Gate { val mutex = Mutex(); var users = 0 }
    private val locks = ConcurrentHashMap<String, Gate>()
    private val parentsRead: MutableSet<String> = ConcurrentHashMap.newKeySet()
    /** "split|parent" pairs judge() refused (memory only): a later look skips them without fetching or counting them */
    private val refused: MutableSet<String> = ConcurrentHashMap.newKeySet()
    /** A candidate parent's meta being fetched: concurrent looks at the same parent share one request */
    private val inflight = ConcurrentHashMap<String, CompletableDeferred<VeraSeriesMerge.Show?>>()
    /** The last few candidate parents read (a 1000-episode show is judged against many splits in one Search) */
    private val shows = object : LinkedHashMap<String, VeraSeriesMerge.Show>(8, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, VeraSeriesMerge.Show>?) = size > SHOWS_KEPT
    }

    /** The verdict for [id] already in memory (no disk read: safe in composition) */
    fun cached(id: String): Known? = known[id]

    fun verdict(id: String): VeraSeriesMerge.Verdict? = (known[id] as? Known.Split)?.verdict

    /** The name to show for a merged [parentId] (rule 5); null when not known */
    fun parentName(parentId: String): String? = parents[parentId]?.name

    /** Whether [parentId] has a known split merged into it, from memory */
    fun isParentCached(parentId: String): Boolean = parents[parentId]?.splits?.isNotEmpty() == true

    /** Whether [parentId] has a known split merged into it, from memory or disk */
    suspend fun isParent(parentId: String): Boolean {
        if (isParentCached(parentId)) return true
        loadParent(parentId)
        return isParentCached(parentId)
    }

    /** The cached verdict for [id], from memory or disk (null: not known yet) */
    suspend fun load(id: String): Known? {
        known[id]?.let { return it }
        val cache = diskCache ?: return null
        val raw = withContext(Dispatchers.IO) { runCatching { cache.getJsonObject(splitKey(id)) }.getOrNull() } ?: return null
        val k = if (raw.optBoolean("not", false)) Known.NotSplit
        else VeraSeriesMerge.Verdict.fromJson(raw)?.takeIf { it.splitId == id }?.let { Known.Split(it) } ?: return null
        known.putIfAbsent(id, k)
        if (k is Known.Split) {
            loadParent(k.verdict.parentId)
            parents.getOrPut(k.verdict.parentId) { Parent(ConcurrentHashMap.newKeySet(), null) }.splits.add(id)
        }
        return known[id]
    }

    /**
     * The split episode behind [parentVideoId] of [parentId] (stream fallback): (split id, split video id), from the
     * verdicts in memory. Null when no known split covers that episode.
     */
    fun splitEpisodeFor(parentId: String, parentVideoId: String): Pair<String, String>? {
        val p = parents[parentId] ?: return null
        for (splitId in p.splits) {
            val v = verdict(splitId) ?: continue
            for ((splitVideo, parentVideo) in v.map) if (parentVideo == parentVideoId) return splitId to splitVideo
        }
        return null
    }

    /**
     * Judges whether series [id] is a split, unless already known. Candidates come from shows already known to hold
     * splits first (a shared name word), then [nearby] (series in the same results with an earlier year and a shared
     * name word), then, when [allowSearch] and [budget] allow, from
     * searches for the split's name shortened word by word (at most 2). At most 2 candidates are judged.
     *
     * The verdict is recorded before another addon's name for the merged show is asked ([altName], up to 6 s): that
     * runs after the lock is released, and its failure (thrown to the caller) leaves the recorded verdict in place.
     */
    suspend fun resolve(
        addons: List<AddonDescriptor>,
        id: String,
        nearby: List<Nearby> = emptyList(),
        allowSearch: Boolean = true,
        budget: Budget? = null,
    ): Known? {
        if (!IMDB_ID_RE.matches(id)) return null
        load(id)?.let { return it }
        // (a known parent is not itself a split here: one level only)
        if (isParent(id)) return Known.NotSplit
        // (REV 206: counted in and out atomically, so the gate is dropped only once no look holds or waits for it; a
        // look between taking the gate and locking it can't see it pruned and a second look make another)
        val gate = locks.compute(id) { _, g -> (g ?: Gate()).also { it.users++ } }!!
        val outcome = try {
            gate.mutex.withLock {
                known[id]?.let { return@withLock Outcome(it) }
                judgeNow(addons, id, nearby, allowSearch, budget)
            }
        } finally {
            // (a gate clearMemory() already dropped is left alone)
            locks.compute(id) { _, g -> if (g !== gate) g else if (--gate.users == 0) null else gate }
        }
        outcome.nameOf?.let { (parentId, cinemetaName) ->
            altName(addons, parentId, cinemetaName)?.let { noteParentName(parentId, it) }
        }
        return outcome.known
    }

    /** What one judgement found; [nameOf] (parent id, Cinemeta's name) when another addon's name is still to ask */
    private class Outcome(val known: Known?, val nameOf: Pair<String, String>? = null)

    private suspend fun judgeNow(
        addons: List<AddonDescriptor>,
        id: String,
        nearby: List<Nearby>,
        allowSearch: Boolean,
        budget: Budget?,
    ): Outcome {
        val splitMeta = fetchMeta(addons, id) ?: return Outcome(null)
        val split = withContext(Dispatchers.Default) { VeraSeriesMerge.showOf(splitMeta, id) }
        if (split.eps.count { it.day != null } < VeraSeriesMerge.MIN_MATCHED || split.name.isBlank()) {
            return Outcome(record(id, Known.NotSplit))
        }
        // failed: something didn't answer (records nothing); capped: every look ran, but stopped at the candidate cap
        var failed = false
        var capped = false
        val seen = HashSet<String>()
        var judged = 0
        fun candidatesOf(list: List<Nearby>): List<Nearby> = list.filter { c ->
            c.id != id && IMDB_ID_RE.matches(c.id) && seen.add(c.id) &&
                VeraSeriesMerge.isParentCandidate(split.name, split.startYear, c.name, c.year)
        }.sortedBy { it.year ?: Int.MAX_VALUE }
        suspend fun tryAll(list: List<Nearby>): Outcome? {
            for (c in list) {
                if (refusedPair(id, c.id)) continue
                if (judged >= MAX_PARENTS_JUDGED) { capped = true; return null }
                judged++
                val parent = parentShow(addons, c.id)
                if (parent == null) { failed = true; continue }
                val verdict = withContext(Dispatchers.Default) { VeraSeriesMerge.judge(split, parent) }
                if (verdict == null) { refused.add(pairKey(id, c.id)); continue }
                val cinemetaName = parent.name.takeIf { it.isNotBlank() }
                val k = record(id, Known.Split(verdict), parentName = cinemetaName, ttlMs = splitTtl(split))
                return Outcome(k, cinemetaName?.let { c.id to it })
            }
            return null
        }
        // Shows already known to hold splits come first: a query's results may not hold the merged show (past the ids
        // looked at, or not returned), so its other seasons are found through the one already known. Their start year
        // isn't kept, so only a shared name word is asked here; judge() decides.
        val knownParents = parents.entries.asSequence()
            .filter { (pid, p) -> pid != id && p.splits.isNotEmpty() && p.name?.let { VeraSeriesMerge.sharesNameWord(split.name, it) } == true }
            .map { (pid, p) -> Nearby(pid, p.name.orEmpty(), null) }
            .filter { seen.add(it.id) }
            .sortedBy { it.id }
            .toList()
        tryAll(knownParents)?.let { return it }
        tryAll(candidatesOf(nearby))?.let { return it }
        // (no searches this time: unfinished, unless the candidate cap already ended the look)
        if (!allowSearch && !capped) return Outcome(null)
        for (q in VeraSeriesMerge.shortQueries(split.name, 2)) {
            if (capped) break
            if (budget != null && budget.searches <= 0) { failed = true; break }
            budget?.let { it.searches-- }
            val found = search(addons, q)
            if (found == null) { failed = true; continue }
            if (!found.complete) failed = true
            val list = found.items.filter { it.optString("type", "series") == "series" }.map { m ->
                Nearby(m.optString("id", ""), m.optString("name", ""), VeraSeriesMerge.startYear(m))
            }
            tryAll(candidatesOf(list))?.let { return it }
        }
        // ("not split" only after the whole look ran, the shortened-name searches included, and nothing failed or
        // ran out of budget: otherwise nothing is recorded and the next look tries again. Stopping at the candidate
        // cap is a finished look: recorded, for a shorter time)
        return when {
            failed -> Outcome(null)
            capped -> Outcome(record(id, Known.NotSplit, ttlMs = CAPPED_TTL_MS))
            else -> Outcome(record(id, Known.NotSplit))
        }
    }

    private fun pairKey(splitId: String, parentId: String) = "$splitId|$parentId"

    private fun refusedPair(splitId: String, parentId: String) = pairKey(splitId, parentId) in refused

    /** A split still airing (an episode in the last [RECENT_DAYS] days) is looked at again sooner: it may grow */
    private fun splitTtl(split: VeraSeriesMerge.Show): Long {
        val last = split.eps.mapNotNull { it.day }.maxOrNull() ?: return SPLIT_TTL_MS
        return if (VeraSeriesMerge.todayEpochDay() - last <= RECENT_DAYS) RECENT_SPLIT_TTL_MS else SPLIT_TTL_MS
    }

    /**
     * Candidate parent [parentId] read once (null: the network failed). Concurrent looks share one request; the last
     * few read stay in memory. A request whose owner was cancelled is asked again by the next waiter.
     */
    private suspend fun parentShow(addons: List<AddonDescriptor>, parentId: String): VeraSeriesMerge.Show? {
        while (true) {
            synchronized(shows) { shows[parentId] }?.let { return it }
            val mine = CompletableDeferred<VeraSeriesMerge.Show?>()
            val other = inflight.putIfAbsent(parentId, mine)
            if (other != null) {
                try {
                    return other.await()
                } catch (e: CancellationException) {
                    currentCoroutineContext().ensureActive()
                    continue
                }
            }
            try {
                val meta = fetchMeta(addons, parentId)
                val show = meta?.let { withContext(Dispatchers.Default) { VeraSeriesMerge.showOf(it, parentId) } }
                if (show != null) synchronized(shows) { shows[parentId] = show }
                mine.complete(show)
                return show
            } catch (e: Throwable) {
                mine.completeExceptionally(e)
                throw e
            } finally {
                inflight.remove(parentId, mine)
            }
        }
    }

    /**
     * One Search query's lookups over its series results [results] (best first). Every id's cached verdict is read;
     * then ids still unknown that have a possible parent by name (a show known to hold splits, or an earlier series in
     * these results) are judged against those only, a few at a time; then the best few still unknown may also search
     * shortened names, from one shared [Limits.searches] budget. When that found a new parent, the remaining unknown
     * ids are judged again against it, with no more searches. [onPass] runs after each pass (Search recollapses once
     * per pass, not per verdict); [onError] gets a lookup that failed (it records nothing, the next query tries again).
     */
    suspend fun lookUpForSearch(
        addons: List<AddonDescriptor>,
        results: List<Nearby>,
        limits: Limits = Limits(),
        onPass: () -> Unit = {},
        onError: (String, Exception) -> Unit = { _, _ -> },
    ) {
        val ids = results.asSequence().map { it.id }.filter { IMDB_ID_RE.matches(it) }.distinct().take(limits.candidates).toList()
        if (ids.isEmpty()) return
        val byId = results.associateBy { it.id }
        suspend fun guarded(id: String, block: suspend () -> Unit) {
            try {
                block()
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                onError(id, e)
            }
        }
        for (id in ids) guarded(id) { load(id) }
        onPass()
        fun unknown() = ids.filter { known[it] == null }
        fun mayHaveParent(id: String): Boolean {
            val self = byId[id] ?: return true
            if (parents.any { (pid, p) -> pid != id && p.splits.isNotEmpty() && p.name?.let { VeraSeriesMerge.sharesNameWord(self.name, it) } == true }) return true
            return results.any { it.id != id && VeraSeriesMerge.isParentCandidate(self.name, self.year, it.name, it.year) }
        }
        suspend fun nearbyPass() {
            val todo = unknown().filter { mayHaveParent(it) }.take(limits.nearbyLookups)
            if (todo.isEmpty()) return
            val gate = kotlinx.coroutines.sync.Semaphore(limits.parallel)
            kotlinx.coroutines.coroutineScope {
                todo.map { id ->
                    async { gate.withPermit { guarded(id) { resolve(addons, id, results, allowSearch = false) } } }
                }.forEach { it.await() }
            }
            onPass()
        }
        nearbyPass()
        val budget = Budget(limits.searches)
        val parentsBefore = parents.keys.toSet()
        for (id in unknown().take(limits.searchLookups)) {
            if (budget.searches <= 0) break
            guarded(id) { resolve(addons, id, results, allowSearch = true, budget = budget) }
        }
        onPass()
        if ((parents.keys - parentsBefore).isNotEmpty()) nearbyPass()
    }

    /** How much one Search query may look up ([lookUpForSearch]) */
    data class Limits(
        /** series results considered (cached verdicts are free) */
        val candidates: Int = 30,
        /** unknown ones judged against possible parents already at hand, per pass */
        val nearbyLookups: Int = 16,
        val parallel: Int = 3,
        /** unknown ones that may also search shortened names */
        val searchLookups: Int = 3,
        /** shortened-name searches the whole query may spend */
        val searches: Int = 3,
    )

    /** Records a verdict in memory and on disk (for [ttlMs]; the kind's usual time when null); returns it */
    fun record(id: String, k: Known, parentName: String? = null, ttlMs: Long? = null): Known {
        known[id] = k
        val cache = diskCache
        when (k) {
            is Known.NotSplit -> cache?.let { runCatching { it.put(splitKey(id), JSONObject().put("not", true), ttlMs ?: NOT_SPLIT_TTL_MS) } }
            is Known.Split -> {
                val p = parents.getOrPut(k.verdict.parentId) { Parent(ConcurrentHashMap.newKeySet(), null) }
                p.splits.add(id)
                if (!parentName.isNullOrBlank()) p.name = parentName
                cache?.let {
                    runCatching {
                        it.put(splitKey(id), k.verdict.toJson(), ttlMs ?: SPLIT_TTL_MS)
                        it.put(parentKey(k.verdict.parentId), parentJson(p), SPLIT_TTL_MS)
                    }
                }
            }
        }
        return k
    }

    /** The title page learned the merged show's display name (rule 5): Search shows it too */
    fun noteParentName(parentId: String, name: String) {
        val p = parents[parentId] ?: return
        if (name.isBlank() || p.name == name) return
        p.name = name
        diskCache?.let { runCatching { it.put(parentKey(parentId), parentJson(p), SPLIT_TTL_MS) } }
    }

    /** How many ids have a lock kept (tests: every gate is dropped once its looks finish) */
    internal fun locksKept(): Int = locks.size

    fun clearMemory() {
        known.clear()
        parents.clear()
        parentsRead.clear()
        locks.clear()
        refused.clear()
        synchronized(shows) { shows.clear() }
    }

    private suspend fun loadParent(parentId: String) {
        if (!parentsRead.add(parentId)) return
        val cache = diskCache ?: return
        val raw = withContext(Dispatchers.IO) { runCatching { cache.getJsonObject(parentKey(parentId)) }.getOrNull() } ?: return
        val p = parents.getOrPut(parentId) { Parent(ConcurrentHashMap.newKeySet(), null) }
        raw.optJSONArray("splits")?.let { arr -> for (i in 0 until arr.length()) arr.optString(i, "").takeIf { it.isNotEmpty() }?.let(p.splits::add) }
        if (p.name == null) p.name = raw.optString("name", "").takeIf { it.isNotBlank() }
        // (the splits' own verdicts, so a reverse lookup for the stream fallback finds their episode maps)
        for (s in p.splits.toList()) {
            if (known[s] != null) continue
            val v = withContext(Dispatchers.IO) { runCatching { cache.getJsonObject(splitKey(s)) }.getOrNull() }
            VeraSeriesMerge.Verdict.fromJson(v)?.takeIf { it.parentId == parentId }?.let { known.putIfAbsent(s, Known.Split(it)) }
        }
    }

    private fun parentJson(p: Parent): JSONObject =
        JSONObject().put("splits", JSONArray(p.splits.toList().sorted())).apply { p.name?.let { put("name", it) } }

    companion object {
        private val IMDB_ID_RE = Regex("^tt\\d+$")
        const val MAX_PARENTS_JUDGED = 2
        const val SPLIT_TTL_MS = 30L * 24 * 3600 * 1000
        const val NOT_SPLIT_TTL_MS = 14L * 24 * 3600 * 1000
        /** "not split" after the look stopped at [MAX_PARENTS_JUDGED] candidates */
        const val CAPPED_TTL_MS = 3L * 24 * 3600 * 1000
        /** a split that aired in the last [RECENT_DAYS] days */
        const val RECENT_SPLIT_TTL_MS = 3L * 24 * 3600 * 1000
        const val RECENT_DAYS = 60L
        private const val SHOWS_KEPT = 4
        fun splitKey(id: String) = "seriesMerge:v1:split:$id"
        fun parentKey(id: String) = "seriesMerge:v1:parent:$id"
    }
}
