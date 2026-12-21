package com.notdxbi.dxbi.tv.phone.ui.search

import com.notdxbi.dxbi.tv.phone.Row
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.objects
import org.json.JSONArray
import org.json.JSONObject

/**
 * Pure-JVM Discovery, Mood, Spotlight, Brand, and Icon catalog rules.
 * All palette colors are stored as `Long` ARGB hex (0xAARRGGBB) so every rule runs on plain JVM
 * without `android.graphics.Color` or Compose stubs.
 */

internal const val VERA_DEFAULT_LIGHT_ARGB: Long = 0xFF9AD5CAL
internal const val VERA_DEFAULT_GROUND_ARGB: Long = 0xFF192D2BL
internal const val VERA_SPOT_NEW_DARK_ARGB: Long = 0xFF0B2A2AL
internal const val VERA_SPOT_NEW_LIGHT_ARGB: Long = 0xFFBFE6DCL
internal const val VERA_SPOT_GEMS_DARK_ARGB: Long = 0xFF2C1712L
internal const val VERA_SPOT_GEMS_LIGHT_ARGB: Long = 0xFFEBC2B3L

/** Parses `#RGB`, `#RRGGBB`, or `#AARRGGBB` into an ARGB `Long` without `android.graphics.Color`. */
internal fun veraParseArgbHex(hex: String?): Long? {
    if (hex.isNullOrBlank()) return null
    val trimmed = hex.trim()
    if (!trimmed.startsWith("#")) return null
    val raw = trimmed.substring(1)
    return when (raw.length) {
        3 -> {
            val r = raw[0].digitToIntOrNull(16) ?: return null
            val g = raw[1].digitToIntOrNull(16) ?: return null
            val b = raw[2].digitToIntOrNull(16) ?: return null
            0xFF000000L or ((r * 17L) shl 16) or ((g * 17L) shl 8) or (b * 17L)
        }
        6 -> raw.toLongOrNull(16)?.let { 0xFF000000L or it }
        8 -> raw.toLongOrNull(16)
        else -> null
    }
}

internal fun veraParseArgbHexOrDefault(hex: String?, fallback: Long): Long =
    veraParseArgbHex(hex) ?: fallback

internal fun veraIconShape(name: String, compact: Boolean): VeraIconShape? =
    if (compact) VERA_SMALL_ICONS[name] ?: VERA_ICONS[name] else VERA_ICONS[name]

/** A genre's icon, by TMDB's or Cinemeta's name (unrecognized genres default to tvmovie). */
fun veraGenreIcon(name: String): String = when (name.lowercase().trim()) {
    "action", "action & adventure" -> "action"
    "adventure" -> "adventure"
    "animation" -> "animation"
    "comedy" -> "comedy"
    "crime", "film-noir" -> "crime"
    "documentary", "biography" -> "documentary"
    "drama", "soap" -> "drama"
    "family", "kids" -> "family"
    "fantasy" -> "fantasy"
    "history" -> "history"
    "horror" -> "horror"
    "music", "musical" -> "music"
    "mystery" -> "mystery"
    "romance" -> "romance"
    "science fiction", "sci-fi", "sci-fi & fantasy" -> "scifi"
    "thriller" -> "thriller"
    "war", "war & politics" -> "war"
    "western" -> "western"
    else -> "tvmovie"
}

internal data class MoodSubgenreChip(val key: String, val label: String, val adultOnly: Boolean = false)

internal val MOOD_SUBGENRE_CHIPS = listOf(
    MoodSubgenreChip("cozy", "Cozy"),
    MoodSubgenreChip("slice-of-life", "Slice of life"),
    MoodSubgenreChip("slow-burn", "Slow burn"),
    MoodSubgenreChip("time-loop", "Time-bending"),
    MoodSubgenreChip("cyberpunk", "Cyberpunk"),
    MoodSubgenreChip("space-opera", "Space opera"),
    MoodSubgenreChip("coming-of-age", "Coming of age"),
    MoodSubgenreChip("found-family", "Found family"),
    MoodSubgenreChip("survival", "Survival"),
    MoodSubgenreChip("martial-arts", "Martial arts"),
    MoodSubgenreChip("isekai", "Isekai"),
    MoodSubgenreChip("iyashikei", "Iyashikei"),
    MoodSubgenreChip("mecha", "Mecha"),
    MoodSubgenreChip("period-piece", "Period piece"),
    MoodSubgenreChip("road-trip", "Road trip"),
    MoodSubgenreChip("biopic", "Biopic"),
    MoodSubgenreChip("nature", "Nature"),
    MoodSubgenreChip("musical", "Musical"),
    MoodSubgenreChip("noir", "Neo-noir", adultOnly = true),
    MoodSubgenreChip("whodunit", "Whodunit", adultOnly = true),
    MoodSubgenreChip("heist", "Heist", adultOnly = true),
    MoodSubgenreChip("psychological", "Psychological", adultOnly = true),
    MoodSubgenreChip("dark-comedy", "Dark comedy", adultOnly = true),
    MoodSubgenreChip("supernatural", "Supernatural", adultOnly = true),
    MoodSubgenreChip("folk-horror", "Folk horror", adultOnly = true),
    MoodSubgenreChip("true-crime", "True crime", adultOnly = true),
    MoodSubgenreChip("espionage", "Espionage", adultOnly = true),
    MoodSubgenreChip("revenge", "Revenge", adultOnly = true),
)

internal fun veraVisibleMoodSubgenres(kids: Boolean): List<MoodSubgenreChip> =
    MOOD_SUBGENRE_CHIPS.filter { !kids || !it.adultOnly }

internal val MOOD_AVOID_GENRES = listOf(
    27 to "Horror",
    10749 to "Romance",
    35 to "Comedy",
    10752 to "War",
    80 to "Crime",
    28 to "Action",
)

internal val MOOD_PALETTE_ARGB: List<Pair<String, Long>> = listOf(
    "teal" to 0xFF9AD5CAL,
    "amber" to 0xFFE7BF67L,
    "sky" to 0xFF8BC4DCL,
    "coral" to 0xFFEFA080L,
    "rose" to 0xFFE2A5BFL,
    "sage" to 0xFFC6D28DL,
    "lavender" to 0xFFBBB6CFL,
    "indigo" to 0xFF9EB3EFL,
)

internal fun veraMoodDesc(name: String): String = when (name) {
    "Feel-good" -> "Warm comedies and family favorites"
    "Mind-bending" -> "Twists, time loops and smart sci-fi"
    "Adrenaline" -> "Action and thrillers rated 6.5+"
    "Date night" -> "Romantic comedies and love stories"
    "Together" -> "Family adventures and animated favorites"
    "Cozy" -> "Slice-of-life series and warm animation"
    "Scary" -> "Horror films and eerie supernatural series"
    else -> ""
}

internal data class VeraGridContextSpec(
    val title: String,
    val line: String,
    val dotArgb: Long?,
)

internal fun veraGridContextSpec(
    f: JSONObject,
    seeAll: Boolean,
    kids: Boolean,
    sort: String,
    named: String? = null,
    reverse: Boolean = false,
): VeraGridContextSpec {
    val order = when (sort) {
        "newest" -> if (reverse) "oldest first" else "newest first"
        "rated" -> if (reverse) "lowest rated first" else "highest rated first"
        "az" -> if (reverse) "Z to A" else "A to Z"
        "votes" -> if (reverse) "least watched first" else "most watched first"
        else -> if (reverse) "least popular first" else "most popular first"
    }
    val preset = if (f.isNull("preset")) "" else f.optString("preset")
    val films = when (f.optString("type")) { "series" -> "Series"; "all" -> "Films and series"; else -> "Films" }
    if (preset.isNotEmpty()) {
        f.optJSONObject("base")?.optJSONObject("mood")?.let { cm ->
            val dot = veraParseArgbHex(cm.optString("light"))
            val moodId = cm.optString("id")
            val ownLine = cm.optString("line")
            if (cm.optBoolean("custom") || ownLine.isNotEmpty()) {
                return VeraGridContextSpec(preset, ownLine.ifEmpty { "$films, $order" }, dot)
            }
            veraMoodSpecs(kids).firstOrNull { it.id == moodId }?.let { m ->
                return VeraGridContextSpec(m.name, m.line.ifEmpty { "$films, $order" }, dot ?: m.lightArgb)
            }
        }
        veraMoodSpecs(kids).firstOrNull { it.name == preset }?.let { m ->
            return VeraGridContextSpec(m.name, m.line.ifEmpty { "$films, $order" }, m.lightArgb)
        }
        f.optJSONObject("base")?.optJSONObject("person")?.let { pr ->
            val role = pr.optString("role").ifEmpty { "Cast & Crew" }
            return VeraGridContextSpec(preset, "$role · $films, $order", null)
        }
        f.optJSONObject("base")?.optJSONObject("brand")?.let { br ->
            val dot = veraParseArgbHex(br.optString("light"))
            val line = if (f.optJSONObject("base")?.has("network") == true) br.optString("line").ifEmpty { "Series on $preset" }
            else "$films from $preset"
            return VeraGridContextSpec(preset, line, dot)
        }
        return when (preset) {
            "New releases" -> VeraGridContextSpec(
                preset,
                when (f.optString("type")) {
                    "movie" -> "New to streaming or disc, $order"
                    "series" -> "New episodes, $order"
                    else -> "New films and new episodes, $order"
                },
                VERA_SPOT_NEW_LIGHT_ARGB,
            )
            "Hidden gems" -> VeraGridContextSpec(preset, "A little less obvious. Just as good.", VERA_SPOT_GEMS_LIGHT_ARGB)
            "Top rated" -> VeraGridContextSpec(preset, "$films rated 8 or more", null)
            else -> VeraGridContextSpec(
                preset,
                f.optJSONObject("base")?.optString("addon")?.ifEmpty { null }?.let { "$films from $it" } ?: "$films, $order",
                null,
            )
        }
    }
    if (seeAll && sort == "popular" && !reverse) return VeraGridContextSpec("Popular now", "What people are watching now", null)
    return VeraGridContextSpec(named ?: "Browse", "$films, $order", null)
}

internal class VeraMoodSpec(
    val name: String,
    val icon: String,
    val lightArgb: Long,
    val groundArgb: Long,
    val id: String = name.lowercase().replace(" ", "-"),
    val line: String = "",
    val custom: Boolean = false,
    val favorited: Boolean = false,
    val pinned: Boolean = false,
    val defaultType: String = "all",
    val supportsSeries: Boolean = true,
    val supportsMovies: Boolean = true,
    val pinnedType: String? = null,
    val pinnedSort: String = "popular",
    val rawCustom: JSONObject? = null,
    val recipeSig: String = "",
    val apply: (JSONObject) -> JSONObject,
)

internal data class VeraSpotSpec(
    val key: String,
    val kicker: String,
    val title: String,
    val line: String,
    val darkArgb: Long,
    val lightArgb: Long,
    val dotArgb: Long? = null,
)

internal val VERA_SPOT_SPECS: List<VeraSpotSpec> = listOf(
    VeraSpotSpec("new", "SPOTLIGHT", "New releases", "Just out. Find your next watch.", VERA_SPOT_NEW_DARK_ARGB, VERA_SPOT_NEW_LIGHT_ARGB),
    VeraSpotSpec("gems", "SPOTLIGHT", "Hidden gems", "A little less obvious. Just as good.", VERA_SPOT_GEMS_DARK_ARGB, VERA_SPOT_GEMS_LIGHT_ARGB),
)

internal val VERA_SPOT_POPULAR_SPEC = VeraSpotSpec(
    "popular", "SPOTLIGHT", "Popular now", "What people are watching now.", VERA_SPOT_NEW_DARK_ARGB, VERA_SPOT_NEW_LIGHT_ARGB,
)

/** Top rated, a page of Search Home's Browse card (main quest phase 2); it needs a TMDB key for its ratings */
internal val VERA_SPOT_RATED_SPEC = VeraSpotSpec(
    "rated", "SPOTLIGHT", "Top rated", "Rated 8 or more.", VERA_SPOT_GEMS_DARK_ARGB, VERA_SPOT_GEMS_LIGHT_ARGB,
)

/**
 * Search Home's one Browse card, page by page: with a TMDB key New releases, Hidden gems, Popular now and Top rated;
 * without one, Popular now only. [popular] is the popular row's titles, null while it loads. Titles shown on an
 * earlier page aren't shown again, and a page that came back empty is left out ([veraDeduplicateSpotlights]).
 */
internal fun veraBrowseCardPages(
    tmdb: Boolean,
    loaded: Map<String, List<Title>>,
    popular: List<Title>?,
): List<Pair<VeraSpotSpec, List<Title>?>> {
    val pages = if (tmdb) VERA_SPOT_SPECS + VERA_SPOT_POPULAR_SPEC + VERA_SPOT_RATED_SPEC else listOf(VERA_SPOT_POPULAR_SPEC)
    return veraDeduplicateSpotlights(pages, if (popular == null) loaded else loaded + ("popular" to popular))
}

/** The lists Search Home's Browse card loads itself (Popular now comes from the popular row) */
internal val VERA_BROWSE_CARD_LOADS: List<VeraSpotSpec> = VERA_SPOT_SPECS + VERA_SPOT_RATED_SPEC

/** Deduplicates Spotlight preview titles across cards so no two cards share a backdrop/poster; omits empty loaded cards. */
internal fun veraDeduplicateSpotlights(
    spots: List<VeraSpotSpec>,
    loaded: Map<String, List<Title>>,
): List<Pair<VeraSpotSpec, List<Title>?>> {
    val taken = HashSet<String>()
    return spots.mapNotNull { sp ->
        val raw = loaded[sp.key] ?: return@mapNotNull sp to null
        val mine = raw.filter { it.id !in taken }.take(3)
        taken += mine.map { it.id }
        if (mine.isEmpty()) null else sp to mine
    }
}

/** Cold-start fallback list matching JS `BUILTIN_MOODS` (Mood v2: 12 adult moods, kids-safe subset + Together). */
internal fun veraMoodSpecs(kids: Boolean): List<VeraMoodSpec> {
    fun mood(
        id: String,
        name: String,
        line: String,
        icon: String,
        lightHex: String,
        lightArgb: Long,
        groundArgb: Long,
        genres: Map<String, Int> = emptyMap(),
        rating: Double = 0.0,
        any: List<Int> = emptyList(),
        recipeSig: String = "",
        kidsSafe: Boolean = true,
        kidsOnly: Boolean = false,
    ): VeraMoodSpec = VeraMoodSpec(
        name = name,
        icon = icon,
        lightArgb = lightArgb,
        groundArgb = groundArgb,
        id = id,
        line = line,
        defaultType = "all",
        supportsSeries = true,
        recipeSig = recipeSig,
    ) { home ->
        val moodMeta = JSONObject()
            .put("id", id)
            .put("name", name)
            .put("line", line)
            .put("light", lightHex)
            .put("custom", false)
            .put("kidsSafe", kidsSafe)
            .apply {
                if (kidsOnly) put("kidsOnly", true)
                if (recipeSig.isNotEmpty()) put("recipeSig", recipeSig)
            }
        val base = JSONObject()
            .put("genres", JSONObject(genres))
            .put("rating", rating)
            .put("mood", moodMeta)
            .apply { if (any.isNotEmpty()) put("anyGenres", JSONArray(any)) }
        veraPreset(home.put("presetFrom", home.optString("type")).put("type", "all"), name, base)
    }

    return listOfNotNull(
        mood("feel-good", "Feel-good", "Warm comedies, feel-good dramas and family favorites, nothing scary", "feelgood", "#e7bf67", 0xFFE7BF67L, 0xFF30291BL, mapOf("35" to 1, "10751" to 1, "27" to -1)),
        mood("mind-bending", "Mind-bending", "Twists, time loops, psychological puzzles and smart sci-fi", "mindbending", "#8bc4dc", 0xFF8BC4DCL, 0xFF1B2B33L, mapOf("878" to 1, "9648" to 1)),
        if (kids) mood("adrenaline", "Adrenaline", "High-stakes action and adventure rated 6.5 or more", "adrenaline", "#efa080", 0xFFEFA080L, 0xFF35241EL, emptyMap(), 6.5, listOf(28, 12))
        else mood("adrenaline", "Adrenaline", "High-stakes action, thrillers and heists rated 6.5 or more", "adrenaline", "#efa080", 0xFFEFA080L, 0xFF35241EL, emptyMap(), 6.5, listOf(28, 53)),
        if (kids) mood("together", "Together", "Family adventures and animated favorites for everyone", "together", "#e2a5bf", 0xFFE2A5BFL, 0xFF32232BL, mapOf("10751" to 1, "12" to 1), kidsOnly = true)
        else mood("date-night", "Date night", "Romantic comedies and sharp love stories, films and series", "datenight", "#e2a5bf", 0xFFE2A5BFL, 0xFF32232BL, mapOf("10749" to 1, "35" to 1), kidsSafe = false),
        mood("cozy", "Cozy", "Gentle live-action comfort, slice-of-life and warm animation", "cozy", "#c6d28d", 0xFFC6D28DL, 0xFF2B3020L, mapOf("16" to 1, "10751" to 1)),
        if (kids) null else mood("scary", "Scary", "Horror films and eerie supernatural series", "scary", "#bbb6cf", 0xFFBBB6CFL, 0xFF292632L, mapOf("27" to 1), 5.8, kidsSafe = false),
        if (kids) null else mood("late-night", "Late night", "Moody neo-noir, atmospheric crime and slow-burn nocturnal thrillers", "latenight", "#9eb3ef", 0xFF9EB3EFL, 0xFF1D2438L, emptyMap(), 6.6, listOf(80, 9648, 53), kidsSafe = false),
        mood("quick-watch", "Quick watch", "Crisp films under 90 minutes and snappy half-hour series", "quickwatch", "#9ad5ca", 0xFF9AD5CAL, 0xFF192D2BL, emptyMap(), 6.4, listOf(35, 16, 12, 18)),
        mood("hidden-gems", "Hidden gems", "Acclaimed indie, cult and under-the-radar picks worth finding", "hiddengems", "#ebc2b3", 0xFFEBC2B3L, 0xFF2C1712L, emptyMap(), 7.0, listOf(18, 35, 9648, 878, 12)),
        if (kids) null else mood("emotional", "Emotional", "Moving character dramas, tearjerkers and human stories", "emotional", "#e2a5bf", 0xFFE2A5BFL, 0xFF2D1E28L, emptyMap(), 7.0, listOf(18, 10749), kidsSafe = false),
        mood("anime-vibes", "Anime", "Top Japanese anime series and films powered by AniList & TMDB", "anime", "#8bc4dc", 0xFF8BC4DCL, 0xFF182834L, mapOf("16" to 1), 6.0),
        mood("true-stories", "True stories", "Gripping documentaries, real-world history and biopics", "truestories", "#c6d28d", 0xFFC6D28DL, 0xFF232A1EL, emptyMap(), 6.6, listOf(99, 36)),
    )
}

internal fun veraBuiltinMoodSpecFromState(
    obj: JSONObject,
    favorited: Boolean,
    pinned: Boolean,
    pinnedType: String?,
    pinnedSort: String,
): VeraMoodSpec {
    val id = obj.optString("id")
    val name = obj.optString("name").ifEmpty { "Mood" }
    val line = obj.optString("line").ifEmpty { name }
    // The shared catalog and cached states give Together the same icon as Date night.
    val icon = if (id == "together") "together" else obj.optString("icon").takeIf { it in VERA_ICONS } ?: "mindbending"
    val lightHex = obj.optString("light").takeIf { it.startsWith("#") } ?: "#9ad5ca"
    val groundHex = obj.optString("ground").takeIf { it.startsWith("#") } ?: "#192d2b"
    val type = obj.optString("type").takeIf { it == "movie" || it == "series" || it == "all" } ?: "all"
    val supportsSeries = obj.optBoolean("supportsSeries", true)
    val kidsSafe = obj.optBoolean("kidsSafe", id !in setOf("scary", "date-night", "late-night", "emotional"))
    val kidsOnly = obj.optBoolean("kidsOnly", id == "together")
    val recipeSig = obj.optString("recipeSig")
    return VeraMoodSpec(
        name = name,
        icon = icon,
        lightArgb = veraParseArgbHexOrDefault(lightHex, VERA_DEFAULT_LIGHT_ARGB),
        groundArgb = veraParseArgbHexOrDefault(groundHex, VERA_DEFAULT_GROUND_ARGB),
        id = id,
        line = line,
        custom = false,
        favorited = favorited,
        pinned = pinned,
        defaultType = type,
        supportsSeries = supportsSeries,
        supportsMovies = obj.optBoolean("supportsMovies", true),
        pinnedType = pinnedType,
        pinnedSort = pinnedSort,
        recipeSig = recipeSig,
    ) { home ->
        val moodMeta = JSONObject()
            .put("id", id)
            .put("name", name)
            .put("line", line)
            .put("light", lightHex)
            .put("custom", false)
            .put("kidsSafe", kidsSafe)
            .apply {
                if (kidsOnly) put("kidsOnly", true)
                if (recipeSig.isNotEmpty()) put("recipeSig", recipeSig)
            }
        val base = JSONObject().put("genres", JSONObject()).put("mood", moodMeta)
        veraPreset(home.put("presetFrom", home.optString("type")).put("type", type), name, base)
    }
}

internal fun veraCustomMoodSpec(
    obj: JSONObject,
    favorited: Boolean = false,
    pinned: Boolean = false,
    pinnedType: String? = null,
    pinnedSort: String = "popular",
): VeraMoodSpec {
    val id = obj.optString("id")
    val name = obj.optString("name").ifEmpty { "Custom" }
    val line = obj.optString("line").ifEmpty { name }
    val icon = obj.optString("icon").takeIf { it in VERA_ICONS } ?: "mindbending"
    val lightHex = obj.optString("light").takeIf { it.startsWith("#") } ?: "#9ad5ca"
    val groundHex = obj.optString("ground").takeIf { it.startsWith("#") } ?: "#192d2b"
    val rawType = obj.optString("type").takeIf { it == "movie" || it == "series" || it == "all" } ?: "all"
    val rating = obj.optDouble("rating", 0.0)
    val recipeSig = obj.optString("recipeSig")
    val adultGenreIds = setOf(27, 53, 80, 10752, 10749)
    val kidsOnly = obj.optBoolean("kidsSafe", false)
    val rawAny = obj.optJSONArray("anyGenres")
    val anyGenres = if (rawAny != null && rawAny.length() > 0) {
        val out = JSONArray()
        for (i in 0 until rawAny.length()) {
            val g = rawAny.optInt(i, -1)
            if (g > 0 && (!kidsOnly || g !in adultGenreIds)) out.put(g)
        }
        out.takeIf { it.length() > 0 }
    } else null
    val keywords = obj.optJSONArray("keywords")
    val languages = obj.optJSONArray("languages")
    val decades = obj.optJSONArray("decades")
    val hasCompanies = (obj.optJSONArray("companies")?.length() ?: 0) > 0
    val hasNetworks = (obj.optJSONArray("networks")?.length() ?: 0) > 0
    val supportsMovies = obj.optBoolean("supportsMovies", !hasNetworks || hasCompanies)
    val supportsSeries = obj.optBoolean("supportsSeries", !hasCompanies || hasNetworks)
    val type = when {
        supportsMovies && supportsSeries -> rawType
        supportsSeries -> "series"
        else -> "movie"
    }
    return VeraMoodSpec(
        name = name,
        icon = icon,
        lightArgb = veraParseArgbHexOrDefault(lightHex, VERA_DEFAULT_LIGHT_ARGB),
        groundArgb = veraParseArgbHexOrDefault(groundHex, VERA_DEFAULT_GROUND_ARGB),
        id = id,
        line = line,
        custom = true,
        favorited = favorited,
        pinned = pinned,
        defaultType = type,
        supportsSeries = supportsSeries,
        supportsMovies = supportsMovies,
        pinnedType = pinnedType,
        pinnedSort = pinnedSort,
        rawCustom = obj,
        recipeSig = recipeSig,
    ) { home ->
        val moodMeta = JSONObject()
            .put("id", id)
            .put("name", name)
            .put("line", line)
            .put("light", lightHex)
            .put("custom", true)
            .put("kidsSafe", kidsOnly)
            .apply {
                if (recipeSig.isNotEmpty()) put("recipeSig", recipeSig)
                if (!kidsOnly && obj.optBoolean("includeAdult")) put("includeAdult", true)
            }
        val base = JSONObject()
            .put("genres", obj.optJSONObject("genres")?.let { JSONObject(it.toString()) } ?: JSONObject())
            .put("rating", rating)
            .put("mood", moodMeta)
            .apply {
                if (anyGenres != null && anyGenres.length() > 0) put("anyGenres", JSONArray(anyGenres.toString()))
                if (keywords != null && keywords.length() > 0) put("keywords", JSONArray(keywords.toString()))
                if (languages != null && languages.length() > 0) put("languages", JSONArray(languages.toString()))
                if (decades != null && decades.length() > 0) put("decades", JSONArray(decades.toString()))
                for (k in listOf("tvGenres", "tvKeywords", "excludeGenres", "excludeKeywords", "subgenres", "seeds", "companies", "networks")) {
                    obj.optJSONArray(k)?.takeIf { it.length() > 0 }?.let { put(k, JSONArray(it.toString())) }
                }
                if (obj.optBoolean("keepTvKeywords")) put("keepTvKeywords", true)
                if (!kidsOnly && obj.optBoolean("includeAdult")) put("includeAdult", true)
                val len = obj.optString("length")
                if (len.isNotEmpty() && len != "any") put("length", len)
                val obs = obj.optString("obscurity")
                if (obs.isNotEmpty() && obs != "any") put("obscurity", obs)
                val av = obj.optString("avoid")
                if (av.isNotEmpty()) put("avoid", av)
                obj.optJSONObject("anilist")?.let { put("anilist", JSONObject(it.toString())) }
            }
        veraPreset(home.put("presetFrom", home.optString("type")).put("type", type), name, base)
    }
}

/** Order Moods in Search's row: Favorited moods first -> Other custom moods -> Remaining built-in moods. */
internal fun veraOrderedMoodSpecs(kids: Boolean, state: JSONObject?): List<VeraMoodSpec> {
    val favList = state?.optJSONArray("favorites")?.let { a -> (0 until a.length()).map { a.optString(it) } }.orEmpty()
    val favSet = favList.toSet()
    val pinSet = state?.optJSONArray("pinnedHome")?.let { a -> (0 until a.length()).map { a.optString(it) } }.orEmpty().toSet()
    val pinCfg = state?.optJSONObject("pinnedConfig")
    fun pinType(id: String): String? = pinCfg?.optJSONObject(id)?.let {
        if (it.isNull("type")) null else it.optString("type").takeIf { t -> t == "all" || t == "movie" || t == "series" }
    }
    fun pinSort(id: String): String = pinCfg?.optJSONObject(id)?.optString("sort")?.takeIf { s -> s == "newest" || s == "rated" } ?: "popular"
    val stateBuiltins = state?.optJSONArray("builtins").objects()
    val builtins = if (stateBuiltins.isNotEmpty()) {
        stateBuiltins
            .filter { !kids || it.optBoolean("kidsSafe", false) }
            .map { o ->
                val id = o.optString("id")
                veraBuiltinMoodSpecFromState(o, favorited = id in favSet, pinned = id in pinSet, pinnedType = pinType(id), pinnedSort = pinSort(id))
            }
    } else {
        veraMoodSpecs(kids).map { m ->
            VeraMoodSpec(
                m.name, m.icon, m.lightArgb, m.groundArgb, m.id, m.line,
                custom = false, favorited = m.id in favSet, pinned = m.id in pinSet,
                defaultType = m.defaultType, supportsSeries = m.supportsSeries, supportsMovies = m.supportsMovies,
                pinnedType = pinType(m.id), pinnedSort = pinSort(m.id),
                recipeSig = m.recipeSig,
                apply = m.apply,
            )
        }
    }
    val customs = state?.optJSONArray("custom").objects()
        .filter { !kids || it.optBoolean("kidsSafe") }
        .map { o ->
            val id = o.optString("id")
            veraCustomMoodSpec(o, favorited = id in favSet, pinned = id in pinSet, pinnedType = pinType(id), pinnedSort = pinSort(id))
        }
    val byId = (customs + builtins).associateBy { it.id }
    val favs = favList.mapNotNull { byId[it] }
    val otherCustom = customs.filter { it.id !in favSet }
    val otherBuiltin = builtins.filter { it.id !in favSet }
    return favs + otherCustom + otherBuiltin
}

internal class VeraBrandSpec(
    val id: Int,
    val name: String,
    val line: String,
    val isNetwork: Boolean,
    val logoPath: String,
    val tintWhite: Boolean,
    val groundArgb: Long,
    val lightArgb: Long,
    val lightHex: String,
    val kidsSafe: Boolean,
) {
    val key: String get() = "${if (isNetwork) "n" else "c"}:$id:$name"
    val apply: (JSONObject) -> JSONObject
        get() = { home ->
            val base = JSONObject()
                .put(if (isNetwork) "network" else "company", id)
                .put("brand", JSONObject().put("kind", if (isNetwork) "network" else "studio").put("name", name).put("line", line).put("light", lightHex))
            veraPreset(home.put("presetFrom", home.optString("type")).put("type", if (isNetwork) "series" else "movie"), name, base)
        }
}

internal val VERA_STUDIO_SPECS: List<VeraBrandSpec> = listOf(
    VeraBrandSpec(41077, "A24", "Indie & auteur films", false, "/1ZXsGaFPgrgS6ZZGS37AqD5uU12.png", true, 0xFF27242BL, 0xFFD4C9BAL, "#d4c9ba", false),
    VeraBrandSpec(3, "Pixar", "Animated features from Pixar", false, "/1TjvGVDMYsj6JBxOAkUHpPEwLf7.png", true, 0xFF14283BL, 0xFF7CC4F5L, "#7cc4f5", true),
    VeraBrandSpec(174, "Warner Bros.", "Films from Warner Bros.", false, "/zhD3hhtKB5qyv7ZeL4uLpNxgMVU.png", false, 0xFF17223DL, 0xFFF0C44DL, "#f0c44d", true),
    VeraBrandSpec(33, "Universal", "Films from Universal Pictures", false, "/8lvHyhjr8oUKOOy2dKXoALWKdp0.png", true, 0xFF15243AL, 0xFF78B4F0L, "#78b4f0", true),
    VeraBrandSpec(2, "Walt Disney", "Films from Walt Disney Pictures", false, "/wdrCwmRnLFJhEoH8GSfymY85KHT.png", true, 0xFF142340L, 0xFF6EA8F7L, "#6ea8f7", true),
    VeraBrandSpec(521, "DreamWorks", "Animated films from DreamWorks", false, "/3BPX5VGBov8SDqTV7wC1L1xShAS.png", true, 0xFF172638L, 0xFF8BC3E8L, "#8bc3e8", true),
    VeraBrandSpec(4, "Paramount", "Films from Paramount Pictures", false, "/gz66EfNoYPqHTYI4q9UEN4CbHRc.png", true, 0xFF13243BL, 0xFF6AA7E8L, "#6aa7e8", true),
    VeraBrandSpec(1632, "Lionsgate", "Films from Lionsgate", false, "/cisLn1YAUuptXVBa0xjq7ST9cH0.png", true, 0xFF2A2216L, 0xFFE0B86EL, "#e0b86e", false),
    VeraBrandSpec(3172, "Blumhouse", "Horror & thriller films from Blumhouse", false, "/kDedjRZwO8uyFhuHamomOhN6fzG.png", true, 0xFF2E1518L, 0xFFE37E84L, "#e37e84", false),
    VeraBrandSpec(5, "Columbia", "Films from Columbia Pictures", false, "/71BqEFAF4V3qjjMPCpLuyJFB9A.png", true, 0xFF1C2433L, 0xFF9BB4D9L, "#9bb4d9", true),
)

internal val VERA_NETWORK_SPECS: List<VeraBrandSpec> = listOf(
    VeraBrandSpec(49, "HBO", "Original series from HBO", true, "/tuomPhY2UtuPTqqFnKMVHvSb724.png", true, 0xFF221B38L, 0xFFB6A3F0L, "#b6a3f0", false),
    VeraBrandSpec(213, "Netflix", "Series on Netflix", true, "/wwemzKWzjKYJFfCeiB57q3r4Bcm.png", false, 0xFF361114L, 0xFFE50914L, "#e50914", true),
    VeraBrandSpec(2552, "Apple TV+", "Original series on Apple TV+", true, "/4KAy34EHvRM25Ih8wb82AuGU7zJ.png", true, 0xFF242428L, 0xFFD0D0D8L, "#d0d0d8", true),
    VeraBrandSpec(2739, "Disney+", "Series on Disney+", true, "/gJ8VX6JSu3ciXHuC2dDGAo2lvwM.png", true, 0xFF112542L, 0xFF5EB2FFL, "#5eb2ff", true),
    VeraBrandSpec(1024, "Prime Video", "Original series on Prime Video", true, "/ifhbNuuVnlwYy5oXA5VIb2YR8AZ.png", true, 0xFF102A38L, 0xFF4CC3F0L, "#4cc3f0", true),
    VeraBrandSpec(174, "AMC", "Series on AMC", true, "/pmvRmATOCaDykE6JrVoeYxlFHw3.png", true, 0xFF2E2414L, 0xFFE6B963L, "#e6b963", false),
    VeraBrandSpec(4330, "Paramount+", "Original series on Paramount+", true, "/fi83B1oztoS47xxcemFdPMhIzK.png", true, 0xFF122444L, 0xFF5B9DFFL, "#5b9dff", true),
    VeraBrandSpec(67, "Showtime", "Series on Showtime", true, "/Allse9kbjiP6ExaQrnSpIhkurEi.png", false, 0xFF361418L, 0xFFEB3A42L, "#eb3a42", false),
    VeraBrandSpec(4, "BBC One", "Series from BBC One", true, "/mVn7xESaTNmjBUyUtGNvDQd3CT1.png", true, 0xFF2F151BL, 0xFFE87A8CL, "#e87a8c", true),
    VeraBrandSpec(3353, "Peacock", "Original series on Peacock", true, "/gIAcGTjKKr0KOHL5s4O36roJ8p7.png", true, 0xFF182628L, 0xFF78D4C8L, "#78d4c8", true),
)

/** Curated Studios & Networks for Search's first screen (always even count for a clean 2-column grid). */
internal fun veraBrandSpecs(type: String, kids: Boolean): List<VeraBrandSpec> {
    val studios = VERA_STUDIO_SPECS.filter { !kids || it.kidsSafe }
    val networks = VERA_NETWORK_SPECS.filter { !kids || it.kidsSafe }
    return when (type) {
        "movie" -> studios.dropLast(studios.size % 2)
        "series" -> networks.dropLast(networks.size % 2)
        else -> {
            val s = studios.take(5)
            val n = networks.take(5)
            buildList {
                for (i in 0 until maxOf(s.size, n.size)) {
                    s.getOrNull(i)?.let(::add)
                    n.getOrNull(i)?.let(::add)
                }
            }.let { it.dropLast(it.size % 2) }
        }
    }
}

/** Default 6 genres on Search's first screen before taste-personalized genres answer (Family replaces Horror for kids). */
internal fun veraDefaultFirstGenres(genres: List<JSONObject>, kids: Boolean): List<JSONObject> {
    val want = listOf("action", "comedy", "drama", if (kids) "family" else "horror", "scifi", "animation")
    return want.mapNotNull { k ->
        genres.firstOrNull { veraGenreIcon(it.optString("name")) == k && it.optString("name").lowercase() != "kids" }
    }
}

/** Home's pinned Mood row See all -> open that exact mood in Search's grid carrying Home's filter chip. */
fun veraMoodGrid(filter: JSONObject, openType: String): JSONObject {
    val copy = JSONObject(filter.toString())
    val type = when (openType) { "movie" -> "movie"; "series" -> "series"; else -> copy.optString("type").ifEmpty { "all" } }
    return copy.put("type", type)
}

/** Detail screen Cast / Director / Creator tap: Search's grid strictly scoped to Cast & Crew credits with full filters. */
fun veraPersonGrid(id: Int?, name: String, role: String? = null, photo: String? = null): JSONObject {
    val person = JSONObject().put("name", name)
    if (id != null && id > 0) person.put("id", id)
    if (!role.isNullOrBlank()) person.put("role", role)
    if (!photo.isNullOrBlank()) person.put("photo", photo)
    return veraGridOf("all")
        .put("preset", name)
        .put("base", JSONObject().put("person", person))
}

/** Detail screen Network / Production tap: Search's grid scoped to that network or production company with full filters. */
fun veraBrandGrid(kind: String, id: Int?, name: String, logo: String? = null, country: String? = null): JSONObject {
    val isNet = kind == "network"
    val brand = JSONObject().put("kind", if (isNet) "network" else "studio").put("name", name)
    if (id != null && id > 0) brand.put("id", id)
    if (!logo.isNullOrBlank()) brand.put("logo", logo)
    if (!country.isNullOrBlank()) brand.put("country", country)
    val base = JSONObject().put("brand", brand)
    if (id != null && id > 0) base.put(if (isNet) "network" else "company", id)
    else base.put("brandLookup", JSONObject().put("kind", if (isNet) "network" else "studio").put("name", name))
    return veraGridOf(if (isNet) "series" else "all")
        .put("preset", name)
        .put("base", base)
}

private val DISCOVER_LINK_RE = Regex("""#/discover/([^/]+)/([^/]+)/([^/?]+)""")

internal fun veraRowGridPure(
    link: String,
    rows: List<Row>,
    decode: (String) -> String,
    takePendingMood: () -> JSONObject?,
): JSONObject? {
    if (link.startsWith("vera:mood:")) return takePendingMood()
    val (base, type, id) = DISCOVER_LINK_RE.find(link)?.destructured
        ?.let { (b, t, c) -> Triple(decode(b), decode(t), decode(c)) } ?: return null
    val row = rows.firstOrNull { it.discover == link }
    val key = "$base|$type|$id"
    return veraGridOf(if (type == "movie") "movie" else "series")
        .put("catalog", key)
        .put("preset", row?.name?.ifEmpty { null } ?: id)
        .put("base", JSONObject().put("catalog", key).put("addon", row?.addon.orEmpty()))
}
