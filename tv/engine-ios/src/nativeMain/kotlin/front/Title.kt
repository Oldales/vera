package front

import com.notdxbi.dxbi.tv.phone.AddonFiles
import com.notdxbi.dxbi.tv.phone.AgeRetryPolicy
import com.notdxbi.dxbi.tv.phone.Load
import com.notdxbi.dxbi.tv.phone.Reviews
import com.notdxbi.dxbi.tv.phone.Score
import com.notdxbi.dxbi.tv.phone.StreamOption
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.Video
import com.notdxbi.dxbi.tv.phone.extractMetaGenres
import com.notdxbi.dxbi.tv.phone.net.RulesSnapshot
import com.notdxbi.dxbi.tv.phone.net.VeraAddonClient
import com.notdxbi.dxbi.tv.phone.net.VeraCollectionRules
import com.notdxbi.dxbi.tv.phone.net.VeraMetaKeep
import com.notdxbi.dxbi.tv.phone.net.VeraSeriesMergeClient
import com.notdxbi.dxbi.tv.phone.net.metaJsonToDetailsJson
import com.notdxbi.dxbi.tv.phone.net.titleMarkedAdult
import com.notdxbi.dxbi.tv.phone.net.titleState
import com.notdxbi.dxbi.tv.phone.objects
import com.notdxbi.dxbi.tv.phone.text
import com.notdxbi.dxbi.tv.phone.ui.StreamSort
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraAbout
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraBrandItem
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraMore
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraPerson
import com.notdxbi.dxbi.tv.phone.ui.detail.veraEpisodeFilled
import com.notdxbi.dxbi.tv.phone.ui.detail.veraTvdbEpisodes
import com.notdxbi.dxbi.tv.phone.ui.sortedAs
import com.notdxbi.dxbi.tv.ranking.VeraTitleMetadata
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject

// The title page (ios/Dxbi/Shared/SharedTitle.swift)

private suspend fun <T> Front.discoveryForViewer(read: suspend (Boolean) -> T?): T? {
    val before = rules.value
    val result = read(before?.adultContent == true && !kids)
    val after = rules.value
    return if (before?.viewerId == after?.viewerId && before?.adultContent == after?.adultContent &&
        before?.kidsAge == after?.kidsAge) result else null
}

internal fun Front.titleAsks(): Map<String, suspend (JSONObject) -> Any?> = mapOf(
    "about" to { o ->
        val r = rules.value
        val defaultAud = r != null && r.kidsAge <= 0 && !r.adultContent
        discoveryForViewer { allow ->
            net.about.about(o.optString("type"), o.optString("id"), defaultAudience = defaultAud, includeAdult = allow)
        }?.let(VeraAbout::from)?.let { aboutJson(it, o.optString("type")) }
    },
    "more" to { o ->
        val who = viewer()
        val before = limits(rules.value)
        moreAnswer.more(who, o.optString("type"), o.optString("id"), refiltersAges = true)?.let {
            moreJson(stillShown(VeraMore.from(it), before))
        }
    },
    "trailers" to { o ->
        val r = rules.value
        val defaultAud = r != null && r.kidsAge <= 0 && !r.adultContent
        discoveryForViewer { net.moreLike.videosRaw(o.optString("type"), o.optString("id"), it, defaultAudience = defaultAud) }
            ?.map { json("key" to it.key, "name" to it.name, "type" to it.type) }
    },
    "filled" to { o -> filled(o.optString("id"), o.optJSONArray("videos").objects().map(Video::from)) },
    "pack" to { o ->
        AddonFiles.asEpisodes(o.optJSONArray("videos").objects().map(Video::from)).map { json("id" to it.id, "season" to it.season, "episode" to it.episode) }
    },
    "split" to { o -> split(o.optString("id"), o.optBoolean("wait", true)) },
    "splitEpisode" to { o -> net.seriesMerge.splitEpisodeFor(o.optString("id"), o.optString("videoId"))?.let { (id, video) -> json("id" to id, "videoId" to video) } },
    "releaseBadge" to { o -> releaseBadge(o) },
    "coming" to { o -> coming(o) },
    "sorted" to { o -> sorted(o) },
    "person" to { o -> discoveryForViewer { net.tmdb.personInfo(o.number("id"), o.optString("name"), it) } },
    "studio" to { o -> net.tmdb.brandInfo(o.optString("kind"), o.number("id"), o.optString("name")) },
)

internal fun Front.titleListens(): Map<String, suspend (JSONObject, (Any) -> Unit) -> Unit> = mapOf(
    "details" to { o, each -> details(o.optString("type"), o.optString("id"), each) },
    "reviews" to { o, each ->
        val all = net.reviews.reviews(o.optString("type"), o.optString("id")) { each(json("scores" to scoresJson(it))) }
        if (all != null) each(reviewsJson(all))
    },
)

internal fun JSONObject.number(key: String): Int? = (opt(key) as? Number)?.toInt()

/** As Android's Stremio.openWith: the saved answer, then the addons', then one with its episode pictures repaired */
private suspend fun Front.details(type: String, id: String, each: (Any) -> Unit) {
    val who = viewer()
    val keep = net.metaKeep
    val turn = Mutex()
    var shown: JSONObject? = null
    var blocked = false
    fun optedIn() = rules.value?.let { it.viewerId == who && it.adultContent && it.kidsAge <= 0 } == true
    fun show(meta: JSONObject) {
        if (titleMarkedAdult(meta) && !optedIn()) {
            blocked = false
            shown = null
            each(json("state" to "Err", "selected" to json("metaPath" to json("type" to type, "id" to id))))
            return
        }
        val genres = net.ageLookup.knownGenres(type, id) ?: extractMetaGenres(meta)
        val state = titleState(rules.value, who, type, id, net.ageLookup.known(type, id), genres)
        blocked = state.block == "pending"
        shown = meta
        each(metaJsonToDetailsJson(meta, state))
    }
    keep?.get(who, type, id)?.let { show(it) }
    val saved = shown
    // (one with its pictures repaired is the last word, also when it comes while the plain one is being saved)
    var repaired = false
    suspend fun take(new: VeraAddonClient.NativeMetaResult, isRepaired: Boolean) = turn.withLock {
        val meta = new.metaJson
        if (new.state != Load.Ready || meta == null || (repaired && !isRepaired)) return@withLock
        repaired = isRepaired
        val slim = VeraMetaKeep.slim(meta)
        if (shown?.let { VeraMetaKeep.same(it, slim) } == true) return@withLock
        show(slim)
        keep?.put(who, type, id, slim)
    }
    coroutineScope {
        val answer = net.addons.fetchMeta(
            addons = addons(),
            type = type,
            id = id,
            allowAdult = ::optedIn,
            mergedParent = type == "series" && net.seriesMerge.isParent(id),
            repairAsyncScope = if (saved == null) this else null,
            onRepaired = { repaired ->
                repaired.metaJson?.takeIf { it.optBoolean(VeraAddonClient.MERGED_NAME_KEY, false) }?.text("name")?.let { net.seriesMerge.noteParentName(id, it) }
                launch { take(repaired, isRepaired = true) }
            },
        )
        answer.metaJson?.takeIf { it.optBoolean(VeraAddonClient.MERGED_NAME_KEY, false) }?.text("name")?.let { net.seriesMerge.noteParentName(id, it) }
        take(answer, isRepaired = false)
    }
    // (a kids profile: whether it's for them has to be looked up, a few times when the sites that know don't answer)
    val tries = AgeRetryPolicy()
    while (blocked) {
        val meta = shown ?: return
        val turn = tries.nextAttempt("$type:$id") ?: return
        delay(turn.pauseMs)
        tries.recordAttempt("$type:$id", turn)
        net.ageLookup.resolveBatch(listOf(Triple(type, id, net.ageLookup.knownGenres(type, id) ?: extractMetaGenres(meta))))
        show(meta)
    }
}

private fun personJson(p: VeraPerson) = json("name" to p.name, "character" to p.character, "photo" to p.photo, "id" to p.id)
private fun brandJson(b: VeraBrandItem) = json("id" to b.id, "kind" to b.kind, "name" to b.name, "logo" to b.logo, "country" to b.country)

private fun aboutJson(a: VeraAbout, type: String): JSONObject {
    val (heading, brands) = a.brands(type)
    return json(
        "writers" to a.writers, "creators" to a.creators,
        "directorItems" to a.directorItems.map(::personJson), "creatorItems" to a.creatorItems.map(::personJson), "cast" to a.cast.map(::personJson),
        "status" to a.status, "released" to a.released, "country" to a.country, "awards" to a.awards, "certification" to a.certification,
        "tmdbScore" to a.tmdbScore, "logo" to a.logo, "anime" to a.anime,
        "heroPosters" to a.heroPosters.map { json("url" to it.url, "thumb" to it.thumb) },
        "posterText" to JSONObject(a.posterText), "seasonPosters" to JSONObject(a.seasonPosters),
        "brandsHeading" to heading, "brands" to brands.map(::brandJson), "release" to a.release?.toJson(),
    )
}

/** A title as the app reads one (Title in ios/Dxbi/Engine/Models.swift) */
internal fun titleJson(t: Title): JSONObject = json(
    "id" to t.id, "type" to t.type, "name" to t.name, "poster" to t.poster, "background" to t.background, "logo" to t.logo,
    "shape" to if (t.wide) "landscape" else null, "year" to t.year, "runtime" to t.runtime, "imdb" to t.imdb,
    "genres" to t.genres.takeIf { it.isNotEmpty() }, "description" to t.description,
    "inLibrary" to t.inLibrary.takeIf { it }, "watched" to t.watched.takeIf { it }, "trailer" to t.trailer,
    // (Search's page reads it back: 18+ may be off by then)
    "adult" to t.adult.takeIf { it },
)

/** A Kids profile's age limit and what it was allowed besides */
private fun limits(rules: RulesSnapshot?) = rules?.let { it.kidsAge to it.allowed }

/**
 * It takes seconds to make, and what the viewer may see can change meanwhile. The page has looked at the ages itself, so
 * one that isn't known here is fine, as long as the limits are the ones from [before].
 */
private fun Front.stillShown(m: VeraMore, before: Any?): VeraMore {
    val now = rules.value
    val same = before == limits(now)
    fun shown(t: Title) = mayShow(t.type, t.id, now) ?: same
    return m.copy(
        like = m.like.filter(::shown),
        collection = m.collection?.let { c -> c.copy(items = c.items.filter { it.current || shown(it.title) }) }?.takeIf { c -> c.items.any { !it.current } },
    )
}

private fun moreJson(m: VeraMore): JSONObject {
    val today = VeraCollectionRules.localTodayIso()
    return json(
        "tmdb" to m.tmdb,
        "like" to m.like.map(::titleJson),
        "videos" to m.videos.map { json("key" to it.key, "name" to it.name, "type" to it.type) },
        "collection" to m.collection?.let { c ->
            json("name" to c.name, "items" to c.items.map { part ->
                val under = VeraCollectionRules.formatSubtitle(part.title.year, part.releaseDate, today, part.upcoming)
                titleJson(part.title).put("line", under.text ?: "").put("current", part.current).put("upcoming", under.upcoming)
            })
        },
    )
}

private fun scoresJson(scores: List<Score>) = scores.map {
    json("source" to it.source, "name" to it.name, "note" to it.note, "value" to it.value, "votes" to it.votes, "url" to it.url)
}

private fun reviewsJson(r: Reviews) = json(
    "scores" to scoresJson(r.scores), "scoresFrom" to r.scoresFrom, "mdbError" to r.problem,
    "critics" to json("text" to r.critics, "url" to r.criticsUrl),
    "audience" to json(
        "reviews" to r.audience.map { json("author" to it.author, "rating" to it.rating, "when" to it.date, "text" to it.text, "url" to it.url) },
        "total" to r.audienceTotal, "url" to r.audienceUrl, "error" to r.audienceProblem,
    ),
    "missing" to r.missing,
)

/** Only what's new, by the video's id. Null without a TVDB key or an answer */
private suspend fun Front.filled(id: String, videos: List<Video>): JSONObject? {
    val episodes = veraTvdbEpisodes(net.tvdb.tvdbEpisodes(id) ?: return null)
    val out = JSONObject()
    for (v in videos) {
        val new = veraEpisodeFilled(v, episodes)
        if (new != v) out.put(v.id, json("title" to new.title.takeIf { it != v.title }, "thumbnail" to new.thumbnail.takeIf { it != v.thumbnail }))
    }
    return out
}

/** As Android's Stremio.splitVerdictFor. A lookup still going after the wait goes on, so the next time knows */
private suspend fun Front.split(id: String, wait: Boolean): JSONObject {
    val merge = net.seriesMerge
    if (merge.load(id) == null && !merge.isParent(id)) {
        val lookup = forViewer("split") { merge.resolve(addons(), id) }
        if (wait) withTimeoutOrNull(SPLIT_WAIT_MS) { lookup.join() }
    }
    return when (val known = merge.load(id)) {
        is VeraSeriesMergeClient.Known.Split -> {
            val v = known.verdict
            json("state" to "split", "parent" to v.parentId, "name" to merge.parentName(v.parentId), "season" to v.season, "video" to v.videoId, "map" to JSONObject(v.map))
        }
        null -> json("state" to if (merge.isParentCached(id)) "own" else "unknown")
        else -> json("state" to "own")
    }
}

/** As Android's (Stremio.SPLIT_REDIRECT_WAIT_MS) */
private const val SPLIT_WAIT_MS = 2_500L

private fun streamState(o: JSONObject): VeraTitleMetadata.StreamState {
    val streams = o.optJSONArray("streams")?.let { list ->
        list.objects().map { VeraTitleMetadata.StreamSignal(it.optString("source"), clip = it.optBoolean("clip"), pending = it.optBoolean("pending")) }
    }
    return VeraTitleMetadata.classifyStreamState(streams, o.optBoolean("settled"))
}

private fun releaseBadge(o: JSONObject): JSONObject? {
    val release = VeraTitleMetadata.ReleaseInfo.fromJson(o.optJSONObject("release")) ?: return null
    val badge = VeraTitleMetadata.formatReleaseBadge(VeraTitleMetadata.classifyMovieRelease(release, streamState = streamState(o))) ?: return null
    return json("label" to badge.label, "detail" to badge.detail, "tone" to badge.tone.name, "kind" to badge.kind.name)
}

/** "Coming Jan 9", for where Play is when it isn't out */
private fun coming(o: JSONObject): String? = VeraTitleMetadata.comingWhen(
    type = o.optString("type"),
    status = o.text("status"),
    released = o.text("released"),
    year = o.text("year"),
    episodes = o.optJSONArray("episodes").objects().map {
        VeraTitleMetadata.EpisodeFact(if (it.isNull("season")) null else it.optInt("season"), it.text("released"), it.optBoolean("upcoming"))
    },
    release = VeraTitleMetadata.ReleaseInfo.fromJson(o.optJSONObject("release")),
    streamState = streamState(o),
)?.let { VeraTitleMetadata.comingLabel(it) }

private fun sorted(o: JSONObject): JSONArray {
    // (what each stream is asked by comes from the app; its place in the list it gave is what goes back)
    val streams = o.optJSONArray("streams").objects().map { StreamOption.from(it.optInt("index"), it) }
    val by = StreamSort.entries.first { it.name == o.optString("by") }
    return JSONArray(streams.sortedAs(by, o.text("quality"), o.text("provider"), o.optBoolean("ready")).map { it.index })
}
