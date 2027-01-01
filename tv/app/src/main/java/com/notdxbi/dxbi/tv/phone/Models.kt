package com.notdxbi.dxbi.tv.phone

import androidx.compose.runtime.Immutable
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONArray
import org.json.JSONObject

// What the native screens show, read from the JSON dxbi-engine.js sends (see its views)

fun JSONArray?.objects(): List<JSONObject> =
    if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }

fun JSONArray?.strings(): List<String> =
    if (this == null) emptyList() else (0 until length()).mapNotNull { opt(it) as? String }

/** A string that's really there: null for missing, JSON null and "" */
fun JSONObject.text(key: String): String? = if (isNull(key)) null else optString(key).takeIf { it.isNotEmpty() }

@Immutable
data class Title(
    val id: String,
    val type: String,
    val name: String,
    val poster: String? = null,
    val background: String? = null,
    val logo: String? = null,
    val wide: Boolean = false,
    val year: String? = null,
    val runtime: String? = null,
    val imdb: String? = null,
    val genres: List<String> = emptyList(),
    val description: String? = null,
    val inLibrary: Boolean = false,
    val watched: Boolean = false,
    val trailer: String? = null,
    val reason: String? = null,
    // Series merge (REV 205): a merged show Search shows through one of its split series ("Season 7"), and the
    // episode its title page opens on
    val veraLabel: String? = null,
    val veraOpenVideoId: String? = null,
    // (and the name Search matched before the card took the merged show's name: "lost galaxy" still finds
    // "Power Rangers Lost Galaxy" shown as "Mighty Morphin Power Rangers")
    val veraMatchName: String? = null,
    // (a Library item's own saved episode, state.video_id: a split series opened from Library opens the merged show
    // on that episode)
    val veraSavedVideoId: String? = null,
    // (its addon marks it adult, AdultSafetySpec.lean section 13: a list kept from before 18+ went off leaves it out)
    val adult: Boolean = false,
) {
    /** The name Search matches the typed words against */
    val searchName: String get() = veraMatchName ?: name

    /** Art for a card: the poster, or for titles without one the backdrop */
    val art: String? get() = poster ?: background ?: if (id.startsWith("tt")) "https://images.metahub.space/poster/small/$id/img" else null
    val backdrop: String? get() = background ?: if (id.startsWith("tt")) "https://images.metahub.space/background/medium/$id/img" else poster

    companion object {
        fun from(o: JSONObject) = Title(
            id = o.optString("id"),
            type = o.optString("type"),
            name = o.optString("name"),
            poster = o.text("poster"),
            background = o.text("background"),
            logo = o.text("logo"),
            wide = o.optString("shape") == "landscape",
            year = o.text("year"),
            runtime = o.text("runtime"),
            imdb = o.text("imdb") ?: o.text("imdbRating"),
            genres = o.optJSONArray("genres").strings(),
            description = o.text("description"),
            inLibrary = o.optBoolean("inLibrary"),
            watched = o.optBoolean("watched"),
            trailer = o.text("trailer"),
            reason = o.text("reason"),
            veraSavedVideoId = o.text("savedVideoId"),
            adult = o.optBoolean("adult"),
        )
    }
}

enum class Load { None, Loading, Ready, Err }

private fun load(o: JSONObject, key: String = "state") = when (o.optString(key)) {
    "Ready" -> Load.Ready
    "Loading" -> Load.Loading
    "Err" -> Load.Err
    else -> Load.None
}

internal fun <T> dedupeByKey(items: List<T>, keyOf: (T) -> String?): List<T> {
    if (items.size <= 1) return items
    val seen = HashSet<String>(items.size)
    val out = ArrayList<T>(items.size)
    for (item in items) {
        val k = keyOf(item)
        if (k.isNullOrBlank() || seen.add(k)) out.add(item)
    }
    return out
}

data class Row(val index: Int, val key: String, val name: String, val type: String, val addon: String, val discover: String?, val state: Load, val items: List<Title>, val late: Boolean = false) {
    companion object {
        fun from(o: JSONObject) = Row(
            index = o.optInt("index"),
            key = o.optString("key"),
            name = o.optString("name"),
            type = o.optString("type"),
            addon = o.optString("addon"),
            discover = o.text("discover"),
            state = load(o),
            items = dedupeByKey(o.optJSONArray("items").objects().map(Title::from)) {
                if (it.type.isNotBlank() && it.id.isNotBlank()) "${it.type}:${it.id}" else null
            },
            // (Vera: a search list that hasn't answered in SEARCH_LATE_MS: typed Search stops waiting on it, REV 121)
            late = o.optBoolean("late"),
        )

        fun list(state: JSONObject?) = state?.optJSONArray("catalogs").objects().map(::from)
    }
}

@Immutable
data class Continue(val title: Title, val progress: Float, val videoId: String?, val newEpisodes: Int, val veraPlay: String? = null) {
    companion object {
        fun list(state: JSONObject?) = dedupeByKey(
            state?.optJSONArray("items").objects().map { o ->
                Continue(Title.from(o), (o.optDouble("progress", 0.0) / 100.0).toFloat().coerceIn(0f, 1f), o.text("videoId"), o.optInt("notifications"), o.text("play"))
            },
        ) { if (it.title.type.isNotBlank() && it.title.id.isNotBlank()) "${it.title.type}:${it.title.id}" else null }
    }
}

@Immutable
data class Video(
    val id: String,
    val title: String,
    val season: Int?,
    val episode: Int?,
    val thumbnail: String?,
    val released: String?,
    val overview: String?,
    val watched: Boolean,
    val progress: Float?,
    val upcoming: Boolean,
) {
    companion object {
        fun from(o: JSONObject) = Video(
            id = o.optString("id"),
            title = o.optString("title"),
            season = if (o.isNull("season")) null else o.optInt("season"),
            episode = if (o.isNull("episode")) null else o.optInt("episode"),
            thumbnail = o.text("thumbnail"),
            released = o.text("released"),
            overview = o.text("overview"),
            watched = o.optBoolean("watched"),
            progress = if (o.isNull("progress")) null else (o.optDouble("progress", 0.0) / 100.0).toFloat(),
            upcoming = o.optBoolean("upcoming"),
        )
    }
}

data class Stream(
    val name: String,
    val description: String,
    val url: String?,
    val torrent: Boolean,
    val trailer: Boolean,
    val externalUrl: String?,
    val filename: String?,
    val headers: Map<String, String>,
    val play: String?,
) {
    companion object {
        fun from(o: JSONObject) = Stream(
            name = o.optString("name"),
            description = o.optString("description"),
            url = o.text("url"),
            torrent = o.text("infoHash") != null,
            trailer = o.text("ytId") != null,
            externalUrl = o.text("externalUrl"),
            filename = o.text("filename"),
            headers = o.optJSONObject("headers")?.let { h -> h.keys().asSequence().associateWith { h.optString(it) } } ?: emptyMap(),
            play = o.text("play"),
        )
    }
}

/** A stream as dx.bi's stream list reads it (api.phone.streams: describeStream in the plugin) */
@Immutable
data class StreamOption(
    val index: Int,
    val play: String,
    val addon: String,
    val filename: String,
    val label: String,
    val torrent: Boolean,
    val provider: String,
    val site: String,
    val codec: String,
    val instant: Boolean,
    val pending: Boolean,
    val lesser: Boolean,
    val res: Int,
    val hdr: Boolean,
    val dv: Boolean,
    val size: Double,
    val seeds: Int,
    val source: String,
    val langs: List<String>,
    // Vera: the plugin's Best match rank (higher first)
    val veraRank: Double = 0.0,
    // Vera: it has a word the viewer prefers (Settings → Streams)
    val veraPrefer: Boolean = false,
    // (REV 143: the number of the plugin's answer that listed it, handed back with a Play started from it, so the
    // problem log has the limit and target that answer's pick was made under; 0 when unknown)
    val veraAnswer: Int = 0,
    // (REV 146: a film's trailer, sample or extra, by its length or size: never Play's pick, shown to play by hand)
    val clip: Boolean = false,
    val canHideFile: Boolean = false,
    // (REV 229: what its name says its sound is, the plugin's veraSoundOf: "dts", "dolby", "plain" or "")
    val sound: String = "",
    // Vera: a TV can be handed its link: not a torrent, and nothing to send along with it (the plugin's isCastableStream)
    val castable: Boolean = true,
) {
    val quality: String get() = qualityOf(res)
    /** A TV can be handed it */
    val forTv: Boolean get() = castable && !torrent
    val sizeText: String? get() = if (size <= 0) null else if (size >= 1e9) "%.1f GB".format(size / 1e9) else "%.0f MB".format(size / 1e6)

    /** The picture's quality, as the desktop's Best quality sort scores it: resolution, then Dolby Vision or HDR, then the source */
    val score: Int get() = res * 10 + (if (dv) 3 else if (hdr) 2 else 0) + (SOURCE_RANK[source] ?: 0)

    companion object {
        private val SOURCE_RANK = mapOf("Remux" to 4, "BluRay" to 3, "WEB" to 2, "HDTV" to 1, "CAM" to -10)

        /** A resolution as the stream list names it, and filters by it */
        fun qualityOf(res: Int): String = when (res) { 2160 -> "4K"; 1440 -> "1440p"; 1080 -> "1080p"; 720 -> "720p"; 0 -> "?"; else -> "SD" }

        /** Best quality first; of the same quality, ready to play, then most seeds, then largest */
        val BEST: Comparator<StreamOption> = compareByDescending<StreamOption> { it.score }
            .thenByDescending { it.instant }.thenByDescending { it.seeds }.thenByDescending { it.size }
        fun from(i: Int, o: JSONObject) = StreamOption(
            i, o.optString("play"), o.optString("addon"), o.optString("filename"), o.optString("label"), o.optBoolean("torrent"), o.optString("provider"), o.optString("site"),
            o.optString("codec"), o.optBoolean("instant"), o.optBoolean("pending"), o.optBoolean("lesser"), o.optInt("res"), o.optBoolean("hdr"),
            o.optBoolean("dv"), o.optDouble("size", 0.0), o.optInt("seeds", -1), o.optString("source"), o.optJSONArray("langs").strings(),
            o.optDouble("veraRank", 0.0),
            o.optBoolean("veraPrefer"),
            clip = o.optBoolean("clip"),
            canHideFile = o.optBoolean("canHideFile"),
            sound = o.optString("sound"),
            castable = o.optBoolean("castable", true),
        )
    }
}

data class StreamChoices(val justPlay: Boolean, val settled: Boolean, val videoId: String?, val pick: Int, val sameAsLastTime: Boolean, val items: List<StreamOption>,
    // (REV 143: ready only because Just press Play's early start let it stop waiting: veraPick.quickStart)
    val early: Boolean = false,
    // Vera: the best of them a TV can play, for a cast; -1: none can
    val castPick: Int = -1,
    // Vera: the best one a TV can play in each quality it has one in that's worth offering (castQualityPick in PickerSpec.lean)
    val castQualities: List<Int> = emptyList(),
    // Vera: every addon answered ([settled] can come before that, when none of them can beat Play's own pick)
    val allIn: Boolean = settled) {
    val picked: StreamOption? get() = items.getOrNull(pick)
    val castPicked: StreamOption? get() = items.getOrNull(castPick)

    /** Vera's pick for the TV among those that are [wanted]: its own pick, else the best one of their quality */
    inline fun castBest(wanted: (StreamOption) -> Boolean): StreamOption? =
        castPicked?.takeIf(wanted) ?: castQualities.mapNotNull { items.getOrNull(it) }.firstOrNull(wanted)

    companion object {
        fun from(o: JSONObject) = StreamChoices(
            o.optBoolean("justPlay"), o.optBoolean("settled"), o.text("videoId"), o.optInt("pick", -1), o.optString("how") == "same",
            o.optJSONArray("items").objects().mapIndexed(StreamOption::from).map { it.copy(veraAnswer = o.optInt("answer")) },
            o.optBoolean("early"),
            castPick = o.optInt("castPick", -1),
            castQualities = o.optJSONArray("castQualities")?.let { a -> List(a.length()) { a.optInt(it, -1) } }.orEmpty(),
            allIn = o.optBoolean("allIn", o.optBoolean("settled")),
        )
    }
}

data class StreamGroup(val addon: String, val state: Load, val streams: List<Stream>)

/** Vera: a title's page for this viewer: block ("yes": a kids profile isn't rated for it, "hidden": the kids profile hid it itself, "pending": its rating is being looked up, "no"), Hide and Allow for kids */
data class VeraTitle(val block: String, val viewer: String, val hidden: Boolean, val allowed: Boolean, val canAllow: Boolean) {
    companion object {
        fun from(o: JSONObject?) = o?.let { VeraTitle(it.optString("block", "no"), it.optString("viewer"), it.optBoolean("hidden"), it.optBoolean("allowed"), it.optBoolean("canAllow")) }
    }
}

data class Details(
    val state: Load,
    val metaId: String?,
    val videoId: String?,
    val title: Title?,
    val cast: List<String>,
    val directors: List<String>,
    val videos: List<Video>,
    val resumeVideoId: String?,
    val resumeMs: Long,
    val durationMs: Long,
    val streams: List<StreamGroup>,
    val vera: VeraTitle? = null,
    val coreReady: Boolean = true,
    val inLibraryKnown: Boolean = true,
    /** Vera's own meta lookup for this title (null: not asked yet); with [state], DetailAnswer decides the #24 failure */
    val nativeLoad: Load? = null,
    /** Whether it's out, in its addon's words ("Not yet aired"), and since when (VeraTitleMetadata.comingWhen) */
    val status: String? = null,
    val released: String? = null,
) {
    val seasons: List<Int> get() = videos.mapNotNull { it.season }.distinct().sortedWith(compareBy({ it == 0 }, { it }))

    companion object {
        fun from(o: JSONObject?): Details? {
            if (o == null) return null
            val meta = o.optJSONObject("meta")
            val selected = o.optJSONObject("selected")
            val resume = o.optJSONObject("resume")
            return Details(
                state = load(o),
                metaId = selected?.optJSONObject("metaPath")?.text("id"),
                videoId = selected?.optJSONObject("streamPath")?.text("id"),
                title = meta?.let(Title::from),
                cast = meta?.optJSONArray("cast").strings(),
                directors = meta?.optJSONArray("directors").strings(),
                videos = dedupeByKey(meta?.optJSONArray("videos").objects().map(Video::from)) { it.id.takeIf(String::isNotBlank) },
                resumeVideoId = resume?.text("videoId"),
                resumeMs = resume?.optLong("timeOffset") ?: 0,
                vera = VeraTitle.from(o.optJSONObject("vera")),
                durationMs = resume?.optLong("duration") ?: 0,
                streams = o.optJSONArray("streams").objects().map { g ->
                    StreamGroup(g.optString("addon"), load(g), g.optJSONArray("items").objects().map(Stream::from))
                },
                status = meta?.text("status"),
                released = meta?.text("released"),
            )
        }
    }
}

data class Account(
    val signedIn: Boolean,
    val email: String?,
    val avatar: String?,
    val addons: List<String>,
    val accountId: String? = null,
) {
    /** Stable identity for the signed-in Stremio account across Premium sub-profiles (`parent_id || _id`, else email). */
    val accountKey: String get() = if (!signedIn) "" else accountId?.takeIf { it.isNotEmpty() } ?: email.orEmpty()

    companion object {
        fun from(o: JSONObject?) = o?.let {
            val user = it.optJSONObject("user")
            Account(
                signedIn = it.optBoolean("signedIn"),
                email = user?.text("email"),
                avatar = user?.text("avatar"),
                addons = it.optJSONArray("addons").objects().map { a -> a.optString("name") },
                accountId = it.text("veraShareAccount"),
            )
        }
    }
}

internal data class AccountWatchState(val key: String = "", val hasId: Boolean = false) {
    companion object {
        fun from(a: Account?): AccountWatchState {
            if (a == null || !a.signedIn) return AccountWatchState()
            val id = a.accountId?.takeIf { it.isNotEmpty() }
            if (id != null) return AccountWatchState(id, hasId = true)
            return AccountWatchState(a.email.orEmpty(), hasId = false)
        }
    }
}

internal enum class AccountTransition { NoChange, UpgradeKey, SignedIn, SwitchedAccount, SignedOut }

/**
 * Classifies an incoming `ctx` [Account] snapshot relative to the last observed account identity
 * (mirrors `vera/proofs/AccountWatchSpec.lean`).
 * Keying on `parent_id || _id` (`accountId`) keeps Stremio Premium sub-profile switches (whose `email`
 * can differ per profile) from misfiring as account switches, upgrades legacy email-only cached `ctx`
 * without wiping state, and preserves `prev` on a signed-in snapshot with an empty key.
 */
internal fun classifyAccountTransition(
    prev: AccountWatchState,
    next: Account?,
    fromGuest: Boolean = false,
): Pair<AccountTransition, AccountWatchState> {
    val cur = AccountWatchState.from(next)
    if (cur.key.isEmpty()) {
        if (next != null && !next.signedIn) {
            val action = if (prev.key.isNotEmpty()) AccountTransition.SignedOut else AccountTransition.NoChange
            return action to AccountWatchState()
        }
        return AccountTransition.NoChange to prev
    }
    if (cur.key == prev.key) {
        return AccountTransition.NoChange to AccountWatchState(cur.key, prev.hasId || cur.hasId)
    }
    if (!prev.hasId && prev.key.isNotEmpty() && cur.hasId) {
        return AccountTransition.UpgradeKey to cur
    }
    val action = if (prev.key.isNotEmpty() || fromGuest) AccountTransition.SwitchedAccount else AccountTransition.SignedIn
    return action to cur
}

/** Matches a cached account tag (startup profiles or pre-update offline replay) against the signed-in account. */
internal fun veraStartupMatchesAccount(savedAccount: String, startAccount: Account?): Boolean {
    if (savedAccount.isEmpty() || startAccount == null || !startAccount.signedIn) return false
    val key = startAccount.accountKey
    if (key.isEmpty()) return false
    return savedAccount == key || (!startAccount.email.isNullOrEmpty() && savedAccount == startAccount.email)
}

/** dx.bi's own Home rows (window.__dxbi.phone) */
data class ListRow(val name: String, val items: List<Title>)

@Immutable
data class Airing(
    val id: String, val name: String, val background: String?, val still: String?, val season: Int, val episode: Int,
    val title: String, val more: Int, val time: Long, val whenText: String, val countdown: String, val out: Boolean,
) {
    companion object {
        fun from(o: JSONObject) = Airing(
            o.optString("id"), o.optString("name"), o.text("background"), o.text("still"), o.optInt("season"), o.optInt("episode"),
            o.optString("title"), o.optInt("more"), o.optLong("time"), o.optString("when"), o.optString("countdown"), o.optBoolean("out"),
        )
    }
}

data class Addon(
    val transportUrl: String, val id: String, val name: String, val version: String, val description: String, val logo: String?,
    val types: List<String>, val official: Boolean, val protected: Boolean, val configurable: Boolean, val configurationRequired: Boolean, val installed: Boolean,
) {
    /** Where the addon lets you set it up (its own web page) */
    val configureUrl: String get() = transportUrl.replace(MANIFEST_JSON_RE, "configure")

    /** [configureUrl] validated as an `http` or `https` URL with a non-empty host. */
    val safeConfigureUrl: String? get() = configureUrl.takeIf(::isSafeHttpUrl)

    companion object {
        internal fun isSafeHttpUrl(url: String?): Boolean {
            val trimmed = url?.trim().orEmpty()
            if (trimmed.isEmpty()) return false
            val colon = trimmed.indexOf(':')
            if (colon <= 0) return false
            val scheme = trimmed.substring(0, colon).lowercase(java.util.Locale.US)
            if (scheme != "http" && scheme != "https") return false
            val rest = trimmed.substring(colon + 1)
            return rest.startsWith("//") && !rest.startsWith("///") && trimmed.toHttpUrlOrNull()?.host?.isNotBlank() == true
        }

        fun from(o: JSONObject) = Addon(
            o.optString("transportUrl"), o.optString("id"), o.optString("name"), o.optString("version"), o.optString("description"), o.text("logo"),
            o.optJSONArray("types").strings(), o.optBoolean("official"), o.optBoolean("protected"), o.optBoolean("configurable"),
            o.optBoolean("configurationRequired"), o.optBoolean("installed"),
        )

        fun dedupe(items: List<Addon>): List<Addon> = dedupeByKey(items) { it.transportUrl.takeIf(String::isNotBlank) }
    }
}

data class Score(val source: String, val name: String, val note: String, val value: String, val votes: Int, val url: String?)
data class Review(val author: String, val rating: Double?, val date: String, val text: String, val url: String?)

data class Reviews(
    val scores: List<Score>, val scoresFrom: String?, val problem: String?,
    val critics: List<String>, val criticsUrl: String?,
    val audience: List<Review>, val audienceTotal: Int, val audienceUrl: String?, val audienceProblem: String?,
    val missing: List<String>,
) {
    companion object {
        fun from(o: JSONObject): Reviews {
            val critics = o.optJSONObject("critics")
            val audience = o.optJSONObject("audience")
            return Reviews(
                scores = o.optJSONArray("scores").objects().map { Score(it.optString("source"), it.optString("name"), it.optString("note"), it.optString("value"), it.optInt("votes"), it.text("url")) },
                scoresFrom = o.text("scoresFrom"),
                problem = o.text("mdbError"),
                critics = critics?.optJSONArray("text").strings(),
                criticsUrl = critics?.text("url"),
                audience = audience?.optJSONArray("reviews").objects().map {
                    Review(it.optString("author"), if (it.isNull("rating")) null else it.optDouble("rating"), it.optString("when"), it.optString("text"), it.text("url"))
                },
                audienceTotal = audience?.optInt("total") ?: 0,
                audienceUrl = audience?.text("url"),
                audienceProblem = audience?.text("error"),
                missing = o.optJSONArray("missing").strings(),
            )
        }
    }
}

data class Setting(val key: String, val type: String, val label: String, val description: String, val group: String, val options: List<Pair<Any?, String>>, val value: Any?, val sharedBy: String = "") {
    companion object {
        fun from(o: JSONObject) = Setting(
            o.optString("key"), o.optString("type"), o.optString("label"), o.optString("description"), o.optString("group"),
            o.optJSONArray("options").objects().map { (if (it.isNull("value")) null else it.opt("value")) to it.optString("label") },
            if (o.isNull("value")) null else o.opt("value"),
            o.optString("sharedBy"),
        )
    }
}

@Immutable
data class Viewer(val id: String, val name: String, val colour: String?, val kids: Boolean, val image: String? = null, val icon: String? = null)

private val MANIFEST_JSON_RE = Regex("""manifest\.json$""")
private val COLLAPSE_WS_RE = Regex("\\s+")
private val RANK_PERSONAL_RE = Regex("for you|recommend|because you|watchlist|\\byour ")
private val RANK_SERVICE_RE = Regex("netflix|prime video|amazon|disney|hbo|\\bmax films|\\bmax series|apple tv|hulu|paramount|peacock|crunchyroll|hidive|starz|showtime|mubi|shudder")
private val RANK_NEW_RE = Regex("\\bnew\\b|trending|latest|this week|airing|now playing|on the air|upcoming|\\brecent")
private val RANK_POPULAR_RE = Regex("popular|\\btop\\b|best|\\brated|most watched")

/**
 * Vera: an addon's row name, tidied: spaces collapsed (Streaming Catalogs names its films "Prime  Video", two
 * spaces, and its series "Prime Video", so Home couldn't tell they were a pair and add Films and Series), and a row
 * named after MyAnimeList says it's anime: "MAL Airing Now" is "Anime Airing Now", "MAL Top Anime" "Top Anime"
 */
internal fun veraName(raw: String): String {
    val name = raw.trim().replace(COLLAPSE_WS_RE, " ")
    if (!name.startsWith("MAL ")) return name
    val rest = name.removePrefix("MAL ")
    return if (rest.contains("anime", ignoreCase = true)) rest else "Anime $rest"
}

/**
 * Vera: where an addon's row goes on a Home its profile hasn't arranged: 0 personal (for you, recommended), 1 new
 * and airing, 2 popular and top rated, 3 the rest (featured, genres, lists), 4 a streaming service's catalog
 * (streaming services: browsing by service comes last). Each group keeps the addons' order, so a source's Films
 * and Series rows stay side by side.
 */
internal fun veraRank(name: String): Int {
    val n = name.lowercase()
    return when {
        RANK_PERSONAL_RE.containsMatchIn(n) -> 0
        RANK_SERVICE_RE.containsMatchIn(n) -> 4
        RANK_NEW_RE.containsMatchIn(n) -> 1
        // (REV 48: words, so "Curated" isn't "rated" and "Imax Films" isn't Max's)
        RANK_POPULAR_RE.containsMatchIn(n) -> 2
        else -> 3
    }
}

data class HomeLayout(val order: List<String>, val hidden: Set<String>, val names: Map<String, String>) {
    companion object {
        val NONE = HomeLayout(emptyList(), emptySet(), emptyMap())
        fun from(o: JSONObject?) = o?.let {
            val names = it.optJSONObject("names")
            HomeLayout(it.optJSONArray("order").strings(), it.optJSONArray("hidden").strings().toSet(), names?.keys()?.asSequence()?.associateWith { k -> names.optString(k) } ?: emptyMap())
        } ?: NONE
    }

    /** Home's rows as the viewer arranged them: their order first, anything new after, hidden ones left out */
    fun arrange(rows: List<Row>): List<Row> {
        val visible = rows.filter { it.key !in hidden }.map { r -> names[r.key]?.let { r.copy(name = it) } ?: veraName(r.name).let { n -> if (n == r.name) r else r.copy(name = n) } }
        // Vera: not arranged by the profile: personal rows first, then new and popular ones, then the rest
        if (order.isEmpty()) return visible.withIndex().sortedWith(compareBy({ veraRank(it.value.name) }, { it.index })).map { it.value }
        val place = order.withIndex().associate { (i, k) -> k to i }
        return visible.sortedBy { place[it.key] ?: (order.size + it.index) }
    }
}
