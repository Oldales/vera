package com.notdxbi.dxbi.tv.phone.ui.detail

import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.ranking.VeraTitleMetadata
import org.json.JSONObject

/** One of the cast or crew: TMDB id, character/role and photo when TMDB/TVDB/TVMaze has them */
data class VeraPerson(val name: String, val character: String?, val photo: String?, val id: Int? = null)

/** A Network or Production company pill shown on the title page */
data class VeraBrandItem(val id: Int?, val kind: String, val name: String, val logo: String?, val country: String? = null)

/** What a title's page shows beyond Stremio's model: from phone.veraAbout (Cinemeta, TMDB, TVDB v4, TVMaze) */
data class VeraAbout(
    val writers: List<String>,
    val released: String?,
    val country: String?,
    val awards: String?,
    val cast: List<VeraPerson>,
    val creators: List<String> = emptyList(),
    val status: String? = null,
    val heroPoster: String? = null,
    val certification: String? = null,
    val logo: String? = null,
    val tmdbScore: String? = null,
    val seasonPosters: Map<Int, String> = emptyMap(),
    val networks: List<VeraBrandItem> = emptyList(),
    val companies: List<VeraBrandItem> = emptyList(),
    val directorItems: List<VeraPerson> = emptyList(),
    val creatorItems: List<VeraPerson> = emptyList(),
    /** Japanese animation: a series shows its studio rather than the TV network */
    val anime: Boolean = false,
    /** TMDB poster file names ("abc.jpg") and whether each has words on it (its title, mostly) */
    val posterText: Map<String, Boolean> = emptyMap(),
    /** The textless posters, best first ([heroPoster] is the first): the hero shows one that isn't the card's art */
    val heroPosters: List<VeraHeroCandidate> = emptyList(),
    /** True on an early About snapshot while TVDB posters are still loading (only wide TMDB posters are present). */
    val heroProvisional: Boolean = false,
    /** Structured movie release dates (theatrical + digital/physical/TV) from TMDB `release_dates` */
    val release: VeraTitleMetadata.ReleaseInfo? = null,
) {
    /** The pills' heading and pills: a series' networks (an anime's studios), a film's production companies */
    fun brands(type: String): Pair<String, List<VeraBrandItem>> {
        val origins = country?.split(',')?.map { it.trim() }?.filter { it.isNotEmpty() }.orEmpty()
        val cleanCos = VeraTitleMetadata.dedupeBrands(
            items = companies,
            originCountries = origins,
            isCompany = true,
            nameOf = { it.name },
            idOf = { it.id },
            logoOf = { it.logo },
            countryOf = { it.country },
        )
        return when {
            type != "series" -> "Production" to cleanCos.take(4)
            anime && cleanCos.isNotEmpty() -> "Studio" to cleanCos.take(4)
            else -> {
                val cleanNets = VeraTitleMetadata.dedupeBrands(
                    items = networks,
                    originCountries = origins,
                    isCompany = false,
                    nameOf = { it.name },
                    idOf = { it.id },
                    logoOf = { it.logo },
                    countryOf = { it.country },
                )
                val pills = VeraTitleMetadata.selectSeriesBrandPills(
                    networks = cleanNets,
                    companies = cleanCos,
                    originCountries = origins,
                    nameOf = { it.name },
                    idOf = { it.id },
                    logoOf = { it.logo },
                    countryOf = { it.country },
                )
                (if (pills.size > 1 && cleanNets.size > 1) "Networks" else "Network") to pills
            }
        }
    }

    companion object {
        /** One of each in a cast row (Cinemeta, TVDB and TVMaze lists can repeat someone): the row's key */
        fun personKey(p: VeraPerson) = "${p.id ?: p.name}:${p.character.orEmpty()}"

        fun from(o: JSONObject?): VeraAbout? {
            if (o == null) return null
            fun str(k: String) = if (o.isNull(k)) null else o.optString(k).takeIf { it.isNotBlank() }
            fun parsePeople(key: String): List<VeraPerson> = o.optJSONArray(key)?.let { a ->
                (0 until a.length()).mapNotNull { i ->
                    val p = a.optJSONObject(i) ?: return@mapNotNull null
                    val name = p.optString("name").takeIf { it.isNotBlank() } ?: return@mapNotNull null
                    VeraPerson(
                        name = name,
                        character = if (p.isNull("character")) null else p.optString("character").takeIf { it.isNotBlank() },
                        photo = if (p.isNull("photo")) null else p.optString("photo").takeIf { it.startsWith("https://") },
                        id = if (p.isNull("id")) null else p.optInt("id").takeIf { it > 0 },
                    )
                }.distinctBy { personKey(it) }
            }.orEmpty()
            fun parseBrands(key: String, defaultKind: String): List<VeraBrandItem> = o.optJSONArray(key)?.let { a ->
                (0 until a.length()).mapNotNull { i ->
                    val b = a.optJSONObject(i) ?: return@mapNotNull null
                    val name = b.optString("name").takeIf { it.isNotBlank() } ?: return@mapNotNull null
                    VeraBrandItem(
                        id = if (b.isNull("id")) null else b.optInt("id").takeIf { it > 0 },
                        kind = b.optString("kind").ifBlank { defaultKind },
                        name = name,
                        logo = if (b.isNull("logo")) null else b.optString("logo").takeIf { it.startsWith("https://") },
                        country = if (b.isNull("country")) null else b.optString("country").takeIf { it.isNotBlank() },
                    )
                }
            }.orEmpty()

            val writers = o.optJSONArray("writers")?.let { a -> (0 until a.length()).map { a.optString(it) }.filter { it.isNotBlank() } }.orEmpty()
            val creators = o.optJSONArray("creators")?.let { a -> (0 until a.length()).map { a.optString(it) }.filter { it.isNotBlank() } }.orEmpty()
            val heroPoster = str("heroPoster")?.takeIf { it.startsWith("https://") }
            val logo = str("logo")?.takeIf { it.startsWith("https://") }
            val seasonPosters = buildMap {
                val sp = o.optJSONObject("seasonPosters")
                sp?.keys()?.forEach { k ->
                    val num = k.toIntOrNull() ?: return@forEach
                    val url = sp.optString(k).takeIf { it.startsWith("https://") } ?: return@forEach
                    put(num, url)
                }
            }
            val posterText = buildMap {
                val pt = o.optJSONObject("posterText")
                pt?.keys()?.forEach { k -> if (k.isNotBlank() && pt.opt(k) is Boolean) put(k, pt.getBoolean(k)) }
            }
            val heroPosters = o.optJSONArray("heroPosters")?.let { a ->
                (0 until a.length()).mapNotNull { i ->
                    val c = a.optJSONObject(i) ?: return@mapNotNull null
                    val url = c.optString("url").takeIf { it.startsWith("https://") } ?: return@mapNotNull null
                    VeraHeroCandidate(url, c.optString("thumb").takeIf { it.startsWith("https://") } ?: url)
                }
            }.orEmpty().ifEmpty { listOfNotNull(heroPoster?.let { VeraHeroCandidate(it, it) }) }
            return VeraAbout(
                writers = writers,
                released = str("released"),
                country = str("country"),
                awards = str("awards"),
                cast = parsePeople("cast"),
                creators = creators,
                status = str("status"),
                heroPoster = heroPoster,
                certification = str("certification"),
                logo = logo,
                tmdbScore = str("tmdbScore"),
                seasonPosters = seasonPosters,
                networks = parseBrands("networks", "network"),
                companies = parseBrands("companies", "company"),
                directorItems = parsePeople("directorItems"),
                creatorItems = parsePeople("creatorItems"),
                anime = o.optBoolean("anime", false),
                posterText = posterText,
                heroPosters = heroPosters,
                heroProvisional = o.optBoolean("heroProvisional", false),
                release = VeraTitleMetadata.ReleaseInfo.fromJson(o.optJSONObject("release")),
            )
        }
    }
}

/** Bounded in-memory cache of resolved About metadata so returning to a title paints portrait hero, logo & certification on Frame 0 */
internal object VeraAboutCache {
    private const val MAX = 240
    private val map = object : LinkedHashMap<String, VeraAbout>(32, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, VeraAbout>?): Boolean = size > MAX
    }
    operator fun get(type: String, id: String): VeraAbout? = synchronized(map) { map["$type:$id"] }
    operator fun set(type: String, id: String, value: VeraAbout) = synchronized(map) { map["$type:$id"] = value }
    fun clear() = synchronized(map) { map.clear() }
}

/** One of a title's YouTube videos (TMDB's, or Cinemeta's trailer) */
data class VeraVideo(val key: String, val name: String, val type: String)

/** One entry in a title's Collection shelf (chronologically ordered, includes current & upcoming) */
data class VeraCollectionItem(
    val title: Title,
    val releaseDate: String? = null,
    val current: Boolean = false,
    val upcoming: Boolean = false,
)

/** Collection/franchise shelf shown directly above More Like This (always >= 2 items) */
data class VeraCollection(val name: String, val items: List<VeraCollectionItem>)

/** Collection, More Like This, and Trailers & Extras from phone.veraMore (TMDB/TVDB/AniList; vera/reco/more-like.js) */
data class VeraMore(
    val tmdb: Boolean,
    val like: List<Title>,
    val videos: List<VeraVideo>,
    val collection: VeraCollection? = null,
) {
    companion object {
        fun from(o: JSONObject?): VeraMore {
            if (o == null) return VeraMore(true, emptyList(), emptyList(), null)
            fun JSONObject.str(k: String) = if (isNull(k)) null else optString(k).takeIf { it.isNotBlank() }
            val collection = o.optJSONObject("collection")?.let { c ->
                val cName = c.str("name") ?: return@let null
                val items = c.optJSONArray("items")?.let { a ->
                    (0 until a.length()).mapNotNull { i ->
                        val t = a.optJSONObject(i) ?: return@mapNotNull null
                        val id = t.str("id")?.takeIf { it.startsWith("tt") } ?: return@mapNotNull null
                        val type = t.str("type")?.takeIf { it == "movie" || it == "series" } ?: "movie"
                        VeraCollectionItem(
                            title = Title(
                                id = id,
                                type = type,
                                name = t.str("name") ?: "",
                                poster = t.str("poster")?.takeIf { it.startsWith("https://") },
                                year = t.str("year"),
                            ),
                            releaseDate = t.str("releaseDate"),
                            current = t.optBoolean("current", false),
                            upcoming = t.optBoolean("upcoming", false),
                        )
                    }
                }.orEmpty().distinctBy { "${it.title.type}:${it.title.id}" }
                if (items.size >= 2) VeraCollection(cName, items) else null
            }
            val colIds = collection?.items?.mapTo(HashSet()) { it.title.id }.orEmpty()
            val like = o.optJSONArray("like")?.let { a ->
                (0 until a.length()).mapNotNull { i ->
                    val t = a.optJSONObject(i) ?: return@mapNotNull null
                    val id = t.str("id")?.takeIf { it.startsWith("tt") && it !in colIds } ?: return@mapNotNull null
                    Title(id, t.str("type") ?: "movie", t.str("name") ?: "", poster = t.str("poster")?.takeIf { it.startsWith("https://") }, year = t.str("year"))
                }
            }.orEmpty().distinctBy { it.id }
            val videos = o.optJSONArray("videos")?.let { a ->
                (0 until a.length()).mapNotNull { i ->
                    val v = a.optJSONObject(i) ?: return@mapNotNull null
                    val key = v.str("key")?.takeIf { YOUTUBE_KEY_RE.matches(it) } ?: return@mapNotNull null
                    VeraVideo(key, v.str("name") ?: "Video", v.str("type") ?: "Video")
                }
            }.orEmpty().distinctBy { it.key }
            return VeraMore(o.optBoolean("tmdb", true), like, videos, collection)
        }
    }
}

private val YOUTUBE_KEY_RE = Regex("[\\w-]{6,20}")
