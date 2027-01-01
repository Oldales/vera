package com.notdxbi.dxbi.tv.phone

import com.notdxbi.dxbi.tv.phone.net.AgeState
import com.notdxbi.dxbi.tv.phone.net.RulesSnapshot
import com.notdxbi.dxbi.tv.phone.net.VeraAddonClient
import com.notdxbi.dxbi.tv.phone.net.metaJsonToDetailsJson
import com.notdxbi.dxbi.tv.phone.net.titleMarkedAdult
import com.notdxbi.dxbi.tv.phone.net.titleState
import com.notdxbi.dxbi.tv.ranking.VeraTitleIdentity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/**
 * [streamAlias] (series merge, REV 205): the parent's episode had no streams, so the core was asked with a split
 * series' own episode id instead; the page keeps showing (splitVideoId to parentVideoId)'s parent episode.
 */
internal data class OpenTarget(
    val type: String,
    val id: String,
    val videoId: String?,
    val streamAlias: Pair<String, String>? = null,
)

/** [videoId] as the page shows it: a split episode asked for in [target]'s stream fallback is its parent's episode */
internal fun aliasedVideoId(target: OpenTarget?, videoId: String?): String? =
    videoId?.let { v -> target?.streamAlias?.takeIf { it.first == v }?.second ?: v }

/**
 * Series merge (REV 205): what `phone.streams` gets as its `alias` while [target] is a split fallback: the plugin
 * turns every listed link (and its own lookups: Quality, the retry order, the spares) into the merged show's episode,
 * so the player saves the show's own `video_id` and its retries find the list. Null otherwise.
 */
internal fun veraStreamsAlias(target: OpenTarget?): JSONObject? {
    val alias = target?.streamAlias ?: return null
    if (target.videoId != alias.first) return null
    return JSONObject().put("id", target.id).put("from", alias.first).put("to", alias.second)
}

/**
 * Series merge (REV 205) stream fallback: the split episode id to ask streams with when parent episode
 * [parentVideoId] of [type]/[id] came back with none, or null: no known split covers it ([splitEpisodeFor]), or
 * [current] already is that retry (once per opening of the episode: the split's own answer was empty too).
 */
internal fun splitStreamsRetry(
    current: OpenTarget?,
    type: String,
    id: String,
    parentVideoId: String,
    splitEpisodeFor: (parentId: String, parentVideoId: String) -> Pair<String, String>?,
): String? {
    if (current != null && current.type == type && current.id == id && current.streamAlias?.second == parentVideoId) return null
    return splitEpisodeFor(id, parentVideoId)?.second
}

internal data class NativeMetaState(val type: String, val id: String, val result: VeraAddonClient.NativeMetaResult)

internal fun isCanonicalMovieId(type: String, id: String): Boolean =
    type == "movie" && (
        (id.startsWith("tt") && id.length > 2 && id.drop(2).all { it.isDigit() }) ||
            (id.startsWith("tmdb:") && id.length > 5 && id.drop(5).all { it.isDigit() })
        )

internal fun extractMetaGenres(meta: JSONObject?): List<String>? {
    if (meta == null) return null
    val g = meta.optJSONArray("genres").strings()
    if (g.isNotEmpty()) return g
    val links = meta.optJSONArray("links").objects()
        .filter { it.optString("category") == "Genres" }
        .mapNotNull { it.text("name") }
    return links.ifEmpty { null }
}

/**
 * Kids fail-closed block precedence:
 * `"hidden"` first (a title the profile hid itself is offered Unhide, as Allow with PIN can't show it),
 * then `"yes"`, then `"pending"`, else `"no"`.
 */
internal fun stricterBlock(a: String?, b: String?): String = when {
    a == "hidden" || b == "hidden" -> "hidden"
    a == "yes" || b == "yes" -> "yes"
    a == "pending" || b == "pending" -> "pending"
    else -> "no"
}

/**
 * Merges page (`meta_details`) state with native fast-path metadata, repairing Metahub episode
 * thumbnails and combining kids/hidden restriction verdicts fail-closed via [stricterBlock].
 */
internal fun mergeDetails(
    coreJson: JSONObject?,
    nativeMeta: NativeMetaState?,
    rules: RulesSnapshot?,
    target: OpenTarget?,
    activeViewerId: String?,
    continueList: List<Continue>,
    libraryIds: Pair<String, Set<Pair<String, String>>>?,
    knownAge: (type: String, id: String) -> AgeState,
    knownGenres: (type: String, id: String) -> List<String>?,
): Details? {
    val corePath = coreJson?.optJSONObject("selected")?.optJSONObject("metaPath")
    val coreType = corePath?.text("type")
    val coreId = corePath?.text("id")
    val matchesCore = target == null || (coreId == target.id && (coreType == null || coreType == target.type))
    val effectiveCore = if (matchesCore) coreJson else null
    val coreDetails = effectiveCore?.let(Details::from)

    val curType = target?.type ?: coreType ?: return coreDetails
    val curId = target?.id ?: coreId ?: return coreDetails

    val matchingNative = nativeMeta?.takeIf { it.type == curType && it.id == curId }
    val nativeMetaJson = matchingNative?.result?.metaJson
    val expectedViewer = activeViewerId?.takeIf { it.isNotEmpty() }
    // Rules can change while the same title is open, without another metadata request.
    val marked = nativeMetaJson?.let(::titleMarkedAdult) == true ||
        effectiveCore?.optJSONObject("meta")?.let(::titleMarkedAdult) == true
    if (marked && (expectedViewer == null || rules == null || rules.viewerId != expectedViewer ||
            rules.kidsAge > 0 || !rules.adultContent)) {
        return Details.from(JSONObject().put("state", "Err").put("selected",
            JSONObject().put("metaPath", JSONObject().put("type", curType).put("id", curId))))
    }
    // (the core shows the first addon that answers, also one that took the id for another title: TitleIdentitySpec.lean)
    val coreTitle = effectiveCore?.optJSONObject("meta")?.takeIf { coreDetails?.state == Load.Ready }?.let {
        VeraTitleIdentity.core(
            core = it,
            own = nativeMetaJson?.takeIf { matchingNative?.result?.state == Load.Ready },
            ownSettled = target == null || matchingNative?.result?.state == Load.Err,
            id = curId,
        )
    }
    val otherTitle = coreTitle == VeraTitleIdentity.Core.OTHER
    val genres = knownGenres(curType, curId)
        ?: extractMetaGenres(effectiveCore?.optJSONObject("meta")?.takeIf { !otherTitle } ?: nativeMetaJson)
    val nativeVera = if (expectedViewer != null && rules != null && rules.viewerId == expectedViewer) {
        titleState(rules, expectedViewer, curType, curId, knownAge(curType, curId), genres)
    } else null

    if (coreDetails != null && coreTitle == VeraTitleIdentity.Core.WAIT) return coreDetails.copy(
        state = Load.Loading, title = null, cast = emptyList(), directors = emptyList(), videos = emptyList(),
        resumeVideoId = null, resumeMs = 0L, durationMs = 0L, coreReady = false,
    )

    if (coreDetails == null || coreDetails.state != Load.Ready || coreDetails.title == null || otherTitle) {
        if (matchingNative?.result?.state == Load.Ready && nativeMetaJson != null) {
            val base = Details.from(metaJsonToDetailsJson(nativeMetaJson, nativeVera)) ?: return coreDetails
            val cachedIds = libraryIds?.takeIf { expectedViewer != null && it.first == expectedViewer }?.second
            val inLib = cachedIds?.let { (curType to curId) in it } ?: (base.title?.inLibrary == true)
            val cont = continueList.firstOrNull { it.title.id == curId && it.title.type == curType }
            val mergedBlock = stricterBlock(coreDetails?.vera?.block, nativeVera?.block ?: "pending")
            val finalVera = (nativeVera ?: coreDetails?.vera)?.copy(block = mergedBlock)
                ?: VeraTitle("pending", "", false, false, false)
            // (where they left off in another title isn't this one's)
            val resumed = coreDetails?.takeIf { !otherTitle }
            return base.copy(
                // (the page that was asked for, also when its details came under the same title's id elsewhere)
                metaId = curId,
                videoId = aliasedVideoId(target, coreDetails?.videoId ?: target?.videoId ?: base.videoId),
                title = base.title?.copy(inLibrary = inLib),
                resumeVideoId = resumed?.resumeVideoId ?: cont?.videoId,
                resumeMs = resumed?.resumeMs ?: 0L,
                durationMs = resumed?.durationMs ?: 0L,
                streams = coreDetails?.streams.orEmpty(),
                vera = finalVera,
                coreReady = false,
                inLibraryKnown = cachedIds != null,
                nativeLoad = Load.Ready,
            )
        }
        // (main quest #24: the page needs both answers to say the title didn't load; with the core not matched yet,
        // a failed own lookup still comes through, as a details-less Loading page)
        val nativeLoad = matchingNative?.result?.state
        return coreDetails?.copy(nativeLoad = nativeLoad)
            ?: if (nativeLoad == Load.Err) {
                Details(
                    Load.Loading, curId, target?.videoId, null, emptyList(), emptyList(), emptyList(), null, 0L, 0L, emptyList(),
                    coreReady = false, inLibraryKnown = false, nativeLoad = Load.Err,
                )
            } else null
    }

    val coreMeta = effectiveCore?.optJSONObject("meta")
    val readyNativeJson = nativeMetaJson?.takeIf {
        matchingNative?.result?.state == Load.Ready && (coreMeta == null || VeraTitleIdentity.fills(coreMeta, it, curId))
    }
    val repairedVideos = if (readyNativeJson != null) {
        val byId = HashMap<String, String>()
        val bySe = HashMap<Pair<Int, Int>, String>()
        val arr = readyNativeJson.optJSONArray("videos")
        if (arr != null) {
            for (i in 0 until arr.length()) {
                val v = arr.optJSONObject(i) ?: continue
                val thumb = v.text("thumbnail") ?: continue
                if (thumb.contains("episodes.metahub.space")) continue
                v.text("id")?.let { byId[it] = thumb }
                val s = if (v.isNull("season")) null else v.optInt("season")
                val e = if (v.isNull("episode")) null else v.optInt("episode")
                if (s != null && e != null) bySe[s to e] = thumb
            }
        }
        if (byId.isEmpty() && bySe.isEmpty()) coreDetails.videos else coreDetails.videos.map { v ->
            if (!v.thumbnail.isNullOrEmpty() && !v.thumbnail.contains("episodes.metahub.space")) v
            else {
                val alt = byId[v.id] ?: if (v.season != null && v.episode != null) bySe[v.season to v.episode] else null
                if (alt != null) v.copy(thumbnail = alt) else v
            }
        }
    } else coreDetails.videos

    val mergedVera = if (nativeVera != null) {
        nativeVera.copy(block = stricterBlock(coreDetails.vera?.block, nativeVera.block))
    } else {
        (coreDetails.vera ?: VeraTitle("pending", "", false, false, false)).copy(block = "pending")
    }
    val nativeDetails = if (readyNativeJson != null && (curType == "series" || coreDetails.directors.isEmpty() || coreDetails.cast.isEmpty())) {
        Details.from(metaJsonToDetailsJson(readyNativeJson, null))
    } else null
    val videos = if (curType == "series" && nativeDetails != null) seriesVideos(curId, repairedVideos, nativeDetails.videos) else repairedVideos
    val directors = coreDetails.directors.ifEmpty { nativeDetails?.directors.orEmpty() }
    val cast = coreDetails.cast.ifEmpty { nativeDetails?.cast.orEmpty() }
    // (series merge, REV 205: a merged show's name from another addon when it differs from Cinemeta's; display only)
    val mergedName = readyNativeJson?.takeIf { it.optBoolean(VeraAddonClient.MERGED_NAME_KEY, false) }?.text("name")
    val title = if (mergedName != null) coreDetails.title?.copy(name = mergedName) else coreDetails.title
    val videoId = aliasedVideoId(target, coreDetails.videoId)
    return coreDetails.copy(
        cast = cast, directors = directors, videos = videos, vera = mergedVera, title = title, videoId = videoId,
        // (Stremio's core leaves a title's status out)
        status = coreDetails.status ?: readyNativeJson?.text("status"),
        released = coreDetails.released ?: readyNativeJson?.text("released"),
    )
}

/**
 * Series title page with the core ready (REV 205): the core's episode list, unless Vera's own answer (the addon with
 * the most episodes) has more episodes of the same show; then that list, with the core's watched marks, progress and
 * upcoming flags kept by episode id. Otherwise the core's episodes get blank description, picture and air date filled
 * from Vera's answer for seasons with the same episode count (never overwriting).
 */
internal fun seriesVideos(
    showId: String,
    core: List<Video>,
    native: List<Video>,
    today: String = veraUtcDate(com.notdxbi.dxbi.tv.ranking.VeraSeriesMerge.todayEpochDay()),
): List<Video> {
    if (native.isEmpty()) return core
    val prefix = "$showId:"
    if (native.size > core.size && native.all { it.id.startsWith(prefix) }) {
        val coreById = core.associateBy { it.id }
        return native.map { n ->
            val c = coreById[n.id]
            if (c != null) {
                n.copy(
                    watched = c.watched,
                    progress = c.progress,
                    upcoming = c.upcoming,
                    thumbnail = n.thumbnail ?: c.thumbnail,
                    overview = n.overview ?: c.overview,
                    released = n.released ?: c.released,
                )
            } else {
                n.copy(upcoming = n.released?.take(10)?.let { it.length == 10 && it > today } ?: false)
            }
        }
    }
    val coreCount = core.groupingBy { it.season }.eachCount()
    val nativeCount = native.groupingBy { it.season }.eachCount()
    val bySe = native.filter { it.season != null && it.episode != null }.associateBy { it.season to it.episode }
    return core.map { c ->
        if (c.season == null || c.episode == null || coreCount[c.season] != nativeCount[c.season]) return@map c
        val n = bySe[c.season to c.episode] ?: return@map c
        if (c.overview != null && c.thumbnail != null && c.released != null) c
        else c.copy(
            overview = c.overview ?: n.overview,
            thumbnail = c.thumbnail ?: n.thumbnail,
            released = c.released ?: n.released,
        )
    }
}

/**
 * Pure retry-backoff policy for title-page age-rating lookups (REV 106):
 * retries at most [maxTries] times per title within [windowMs] with exponential pause (2, 4, 8, 16 s, capped at 30 s).
 */
internal class AgeRetryPolicy(
    private val nowMs: () -> Long = System::currentTimeMillis,
    val maxTries: Int = META_AGE_TRIES,
    val windowMs: Long = META_AGE_WINDOW_MS,
) {
    data class Attempt(val triesSoFar: Int, val sinceMs: Long, val pauseMs: Long)

    private val attempts = ConcurrentHashMap<String, Pair<Int, Long>>()

    fun nextAttempt(key: String): Attempt? {
        val now = nowMs()
        val (tries, since) = attempts[key]?.takeIf { now - it.second < windowMs } ?: (0 to now)
        if (tries >= maxTries) return null
        return Attempt(tries, since, if (tries > 0) pauseMs(tries) else 0L)
    }

    fun recordAttempt(key: String, attempt: Attempt) {
        attempts[key] = (attempt.triesSoFar + 1) to attempt.sinceMs
    }

    fun clear() {
        attempts.clear()
    }

    companion object {
        const val META_AGE_TRIES = 5
        const val META_AGE_WINDOW_MS = 10 * 60_000L

        fun pauseMs(tries: Int): Long = (2_000L shl (tries - 1).coerceIn(0, 4)).coerceAtMost(30_000L)
    }
}

/**
 * Coordinates title-page pending age-rating retries with deduplication against the active lookup job.
 */
internal class DetailsAgeRetryController(
    val policy: AgeRetryPolicy = AgeRetryPolicy(),
    private val wait: suspend (Long) -> Unit = { delay(it) },
) {
    @Volatile
    private var activeKey: String = ""

    @Volatile
    private var activeJob: Job? = null

    fun ensureMetaAge(
        scope: CoroutineScope,
        type: String,
        id: String,
        genres: List<String>?,
        isStillTarget: () -> Boolean,
        resolveBatch: suspend (List<Triple<String, String, List<String>?>>) -> Unit,
        onResolved: () -> Unit,
    ): Boolean {
        val key = "$type:$id"
        if (activeKey == key && activeJob?.isActive == true) return false
        val attempt = policy.nextAttempt(key) ?: return false
        activeJob?.cancel()
        activeKey = key
        activeJob = scope.launch {
            if (attempt.pauseMs > 0L) wait(attempt.pauseMs)
            policy.recordAttempt(key, attempt)
            resolveBatch(listOf(Triple(type, id, genres)))
            if (isStillTarget()) onResolved()
        }
        return true
    }

    fun cancelActive() {
        activeJob?.cancel()
        activeJob = null
        activeKey = ""
    }

    fun clearAll() {
        cancelActive()
        policy.clear()
    }
}

/**
 * What a title page's direct resume came to (Stremio.tryVeraResumeFromDetail). UNANSWERED: the page never answered
 * (a timeout or a bridge error), so it may already be playing the route: nothing else is started, and the cover
 * stays until the player takes over, the page's VeraResumeFailed opens the streams, Back, or the cover's own 40 s.
 */
enum class VeraDetailResume { LAUNCHED, FALLBACK, SUPERSEDED, UNANSWERED }

/**
 * The page's answer to veraResume (dxbi-engine.js). [launched]: it took the route; [handled]: the route was hidden and
 * the page's own VeraResumeFailed opens the title page. [routeBad]: the route itself can't play, so it isn't tried
 * directly again this session. [superseded]: another viewer, account, request or page took over first; the route is
 * fine. An older page answered true or false (a refusal of the route).
 */
internal data class VeraResumeAnswer(
    val launched: Boolean,
    val routeBad: Boolean = false,
    val superseded: Boolean = false,
    val handled: Boolean = false,
) {
    /** The player or the page's VeraResumeFailed takes over from here: the cover stays, nothing more is started */
    val pageOwns: Boolean get() = launched || handled
}

/** [VeraResumeAnswer] from the page's answer (an object, or an older page's true/false); null for no answer */
internal fun veraResumeAnswer(raw: Any?): VeraResumeAnswer? = when (raw) {
    is VeraResumeAnswer -> raw
    true -> VeraResumeAnswer(launched = true)
    false -> VeraResumeAnswer(launched = false, routeBad = true)
    is JSONObject -> VeraResumeAnswer(
        launched = raw.optBoolean("ok", false),
        routeBad = raw.optBoolean("routeBad", false),
        superseded = raw.optBoolean("superseded", false),
        handled = raw.optBoolean("handled", false),
    )
    else -> null
}

/**
 * The episode or film a direct resume is for: Continue Watching's [videoId], or a film's own [id] when it has none
 * (a film's library entry has no videoId). Only an IMDb or TMDB film's (as [Stremio.isCanonicalMovieId]): its player
 * route and the page's saved and failed routes use that id; another film's video is Core's defaultVideoId.
 */
internal fun veraResumeVideoId(type: String, id: String, videoId: String?): String? =
    videoId ?: id.takeIf { type == "movie" && VERA_CANONICAL_FILM.matches(it) }

private val VERA_CANONICAL_FILM = Regex("^(?:tt\\d+|tmdb:\\d+)$")

/**
 * Whether a title page may pick up the saved route directly at [resumeMs] of [durationMs]: a place kept, and not nearly
 * finished (90% or more, into the credits), the same rule as Home's Continue Watching (progress < 0.9) and the page's
 * own veraResuming. An unknown duration (0) only needs a place kept.
 */
internal fun veraCanDirectResume(resumeMs: Long, durationMs: Long): Boolean =
    resumeMs > 0L && (durationMs <= 0L || resumeMs < (durationMs * 0.9).toLong())

/**
 * Home's direct resume, after the page's [answer] to veraResume for [link] (Stremio.launchResume): whether its title
 * page should take over now. No route: yes. A bad route: yes, and the route is marked failed. Superseded (another
 * viewer, account or request came first), handled by the page, playing, or no answer (null: the page may have
 * started the route; a fallback now could start a second player): no, and only a bad route is marked failed.
 */
internal fun veraResumeFallsBack(routes: VeraResumeRoutes, viewer: String, videoId: String, link: String?, answer: Any?): Boolean {
    if (link == null) return true
    val a = veraResumeAnswer(answer) ?: return false
    if (a.launched) return false
    if (a.routeBad) routes.fail(viewer, videoId, link)
    return !a.handled && !a.superseded
}

/**
 * The page's VeraResumeFailed for [viewer]'s route: a route that couldn't play isn't tried directly again this session;
 * a [transient] one (a slow player state, no streaming server yet) only forgets the attempt, so it's tried next time.
 */
internal fun veraResumeFallbackSeen(routes: VeraResumeRoutes, viewer: String, videoId: String, link: String?, transient: Boolean) {
    if (transient) routes.forget(viewer, videoId) else routes.fail(viewer, videoId, link)
}

internal const val VERA_DETAIL_LOOKUP_MS = 2_500L

/**
 * A title page's direct resume, apart from Android: [lookup] finds the viewer's saved route (given up after
 * [lookupMs]: then the usual play), [begin] puts the cover up, [launch] asks the page to play it, [onScreen] says
 * whether that cover still owns the screen. A newer [requests] number, another viewer or a cover taken down
 * (Back) before or after the lookup or the launch is SUPERSEDED, never a second play on top of the newer one.
 */
internal suspend fun veraDetailResume(
    requests: AtomicInteger,
    routes: VeraResumeRoutes,
    videoId: String,
    viewer: () -> String?,
    canResume: () -> Boolean,
    lookup: suspend (viewer: String) -> String?,
    begin: () -> Unit,
    launch: suspend (viewer: String, link: String) -> Any?,
    onScreen: () -> Boolean,
    lookupMs: Long = VERA_DETAIL_LOOKUP_MS,
    isCurrentScreen: () -> Boolean = { true },
): VeraDetailResume {
    val requestViewer = viewer() ?: return VeraDetailResume.FALLBACK
    val previous = requests.get()
    val saved = withTimeoutOrNull(lookupMs) { lookup(requestViewer) }
    // (M5: Back during the lookup pops the page, which stays composed while it slides out: no longer the current
    // screen, so its answer starts nothing)
    if (previous != requests.get() || requestViewer != viewer() || !isCurrentScreen()) return VeraDetailResume.SUPERSEDED
    if (!canResume()) return VeraDetailResume.FALLBACK
    val link = routes.choose(requestViewer, saved, null) ?: return VeraDetailResume.FALLBACK
    if (!isCurrentScreen()) return VeraDetailResume.SUPERSEDED
    begin()
    val request = requests.incrementAndGet()
    // (the cover's taken down by the caller when nothing launched)
    if (!isCurrentScreen()) return VeraDetailResume.SUPERSEDED
    val answer = veraResumeAnswer(launch(requestViewer, link))
    if (answer?.pageOwns == true) {
        if (answer.routeBad) routes.fail(requestViewer, videoId, link)
        return VeraDetailResume.LAUNCHED
    }
    if (request != requests.get() || requestViewer != viewer() || !onScreen()) return VeraDetailResume.SUPERSEDED
    // (no answer: the page may be playing it; neither a second play nor a failed route)
    if (answer == null) return VeraDetailResume.UNANSWERED
    // (another viewer, account or request took over in the page: no duplicate play, and the route stays usable)
    if (answer.superseded) return VeraDetailResume.SUPERSEDED
    if (answer.routeBad) routes.fail(requestViewer, videoId, link)
    return VeraDetailResume.FALLBACK
}

/**
 * The page's phone.veraLastLink answer: the viewer's saved route ([link]), and whether Vera holds one back on purpose
 * ([withheld]: it failed, it's over seven days old or a multi-episode file), when Stremio's own Continue Watching link
 * mustn't stand in for it. A plain string (an older page) is a link; anything else is no record.
 */
internal data class VeraSavedRoute(val link: String?, val withheld: Boolean, val answered: Boolean = true) {
    /** No link of Vera's, and Stremio's own mustn't stand in: withheld on purpose, or the page never answered. */
    val holdsBack: Boolean get() = link == null && (withheld || !answered)

    companion object {
        val NONE = VeraSavedRoute(null, false)
        /** The page didn't answer the lookup in time (or the bridge failed): not known to have no record. */
        val UNANSWERED = VeraSavedRoute(null, withheld = false, answered = false)
    }
}

internal fun veraSavedRoute(answer: Any?): VeraSavedRoute = when (answer) {
    is String -> VeraSavedRoute(answer.takeIf { it.startsWith("#/player/") }, false)
    is JSONObject -> {
        val link = answer.opt("link").let { it as? String }?.takeIf { it.startsWith("#/player/") }
        VeraSavedRoute(link, link == null && answer.optBoolean("withheld", false))
    }
    else -> VeraSavedRoute.NONE
}

/**
 * Home's Continue Watching lookup of the saved route ([lookup]: phone.veraLastLink), given up after [lookupMs] like the
 * title page's. Only a real answer can say there's no record ([VeraSavedRoute.NONE], when Stremio's own link plays):
 * a timeout, a bridge error or a viewer switch (no answer, null) is [VeraSavedRoute.UNANSWERED], and the title page picks.
 */
internal suspend fun veraHomeSavedRoute(lookupMs: Long = VERA_DETAIL_LOOKUP_MS, lookup: suspend () -> Any?): VeraSavedRoute =
    when (val answer = withTimeoutOrNull(lookupMs) { lookup() }) {
        is String, is JSONObject -> veraSavedRoute(answer)
        else -> VeraSavedRoute.UNANSWERED
    }

/** Kept across viewer changes. Cleared on account changes and bounded for long-running sessions. */
internal class VeraResumeRoutes {
    private val attempted = LinkedHashMap<Pair<String, String>, String>()
    private val failedResumeRoutes = LinkedHashSet<Pair<String, String>>()

    fun choose(viewer: String, savedLink: String?, playerLink: String?): String? = synchronized(this) {
        (savedLink ?: playerLink)?.takeUnless { (viewer to it) in failedResumeRoutes }
    }

    /**
     * Home's Continue Watching: Stremio's own [playerLink] only when Vera answered it has no record, never when it
     * withheld one or the lookup went unanswered.
     */
    fun choose(viewer: String, saved: VeraSavedRoute, playerLink: String?): String? =
        choose(viewer, saved.link, playerLink.takeUnless { saved.withheld || !saved.answered })

    fun remember(viewer: String, videoId: String, route: String): Unit = synchronized(this) {
        val key = viewer to videoId
        attempted.remove(key)
        attempted[key] = route
        if (attempted.size > 64) attempted.remove(attempted.keys.first())
    }

    fun fail(viewer: String, videoId: String, link: String? = null): Unit = synchronized(this) {
        val attemptedLink = attempted.remove(viewer to videoId)
        // The page's route may have been normalized. Keep the address used for the original lookup.
        val route = attemptedLink ?: link ?: return
        val key = viewer to route
        failedResumeRoutes.remove(key)
        failedResumeRoutes.add(key)
        if (failedResumeRoutes.size > 64) failedResumeRoutes.remove(failedResumeRoutes.first())
    }

    fun forget(viewer: String, videoId: String): Unit = synchronized(this) {
        attempted.remove(viewer to videoId)
    }

    fun clear(): Unit = synchronized(this) {
        attempted.clear()
        failedResumeRoutes.clear()
    }
}

/** A UTC day number as yyyy-MM-dd (no java.time: minSdk 24 without desugaring) */
internal fun veraUtcDate(epochDay: Long): String = com.notdxbi.dxbi.tv.ranking.VeraSeriesMerge.isoOfDay(epochDay)
