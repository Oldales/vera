package com.notdxbi.dxbi.tv.phone.net

import com.notdxbi.dxbi.tv.phone.VeraTitle
import com.notdxbi.dxbi.tv.ranking.VeraTitleIdentity
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.nio.charset.StandardCharsets
import java.util.Locale

data class CatalogExtra(
    val name: String,
    val isRequired: Boolean,
    val options: List<String> = emptyList(),
)

data class AddonCatalog(
    val id: String,
    val type: String,
    val name: String,
    val extra: List<CatalogExtra>,
    val adult: Boolean = false,
)

data class AddonResource(
    val name: String,
    val types: List<String>?,
    val idPrefixes: List<String>?,
    val full: Boolean = false,
)

data class AddonDescriptor(
    val transportUrl: String,
    val id: String,
    val name: String,
    val types: List<String>,
    val idPrefixes: List<String>?,
    val resources: List<AddonResource>,
    val catalogs: List<AddonCatalog>,
    val adult: Boolean = false,
)

data class AddonBundle(
    val viewer: String,
    val stremioProfileId: String,
    val settled: Boolean,
    val addons: List<AddonDescriptor>,
)

data class AddonCatalogRef(
    val addon: AddonDescriptor,
    val catalog: AddonCatalog,
)

private val VERA_ENTITIES = mapOf(
    "amp" to "&",
    "lt" to "<",
    "gt" to ">",
    "quot" to "\"",
    "apos" to "'",
    "nbsp" to "\u00a0",
)

private val HTML_ENTITY_RE = Regex("&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);")
private val SEASON_FROM_ID_RE = Regex(":(\\d+):\\d+$")
private val EPISODE_FROM_ID_RE = Regex(":\\d+:(\\d+)$")
private val HEX_DIGITS = "0123456789ABCDEF"

private fun JSONObject.str(key: String): String =
    if (isNull(key)) "" else optString(key, "")

private fun JSONObject.optText(key: String): String? =
    str(key).takeIf { it.isNotEmpty() }

private fun JSONObject.optOrNull(key: String): Any? =
    if (isNull(key)) null else opt(key)

private fun JSONObject.nullableStringList(key: String): List<String>? {
    if (!has(key) || isNull(key)) return null
    val arr = optJSONArray(key) ?: return null
    return (0 until arr.length()).mapNotNull { idx ->
        if (arr.isNull(idx)) null else arr.opt(idx) as? String
    }
}

private fun JSONObject.stringOrNumberList(key: String): List<String> {
    if (!has(key) || isNull(key)) return emptyList()
    val arr = optJSONArray(key) ?: return emptyList()
    return (0 until arr.length()).mapNotNull { idx ->
        if (arr.isNull(idx)) null
        else when (val v = arr.opt(idx)) {
            is String -> v
            is Number -> v.toString()
            else -> null
        }
    }
}

private fun parseCatalogExtras(c: JSONObject): List<CatalogExtra> {
    if (c.has("extra") && !c.isNull("extra")) {
        val arr = c.optJSONArray("extra") ?: return emptyList()
        return (0 until arr.length()).mapNotNull { idx ->
            val e = arr.optJSONObject(idx) ?: return@mapNotNull null
            val name = e.str("name")
            if (name.isEmpty()) return@mapNotNull null
            CatalogExtra(
                name = name,
                isRequired = e.optBoolean("isRequired", false),
                options = e.stringOrNumberList("options"),
            )
        }
    }
    val supported = c.nullableStringList("extraSupported").orEmpty()
    val requiredSet = c.nullableStringList("extraRequired").orEmpty().toSet()
    val fromSupported = supported.map { name -> CatalogExtra(name = name, isRequired = name in requiredSet) }
    val extraRequiredOnly = requiredSet.filter { it !in supported }.map { name ->
        CatalogExtra(name = name, isRequired = true)
    }
    return fromSupported + extraRequiredOnly
}

private fun parseResources(arr: JSONArray?): List<AddonResource> {
    if (arr == null) return emptyList()
    return (0 until arr.length()).mapNotNull { idx ->
        if (arr.isNull(idx)) return@mapNotNull null
        when (val item = arr.opt(idx)) {
            is String -> item.takeIf { it.isNotEmpty() }?.let {
                AddonResource(name = it, types = null, idPrefixes = null, full = false)
            }
            is JSONObject -> {
                val name = item.str("name")
                if (name.isEmpty()) null
                else AddonResource(
                    name = name,
                    types = item.nullableStringList("types"),
                    idPrefixes = item.nullableStringList("idPrefixes"),
                    full = true,
                )
            }
            else -> null
        }
    }
}

private fun parseCatalogs(arr: JSONArray?): List<AddonCatalog> {
    if (arr == null) return emptyList()
    return (0 until arr.length()).mapNotNull { idx ->
        val c = arr.optJSONObject(idx) ?: return@mapNotNull null
        val id = c.str("id")
        val type = c.str("type")
        if (id.isEmpty() || type.isEmpty()) return@mapNotNull null
        AddonCatalog(
            id = id,
            type = type,
            name = c.optText("name") ?: id,
            extra = parseCatalogExtras(c),
            adult = titleMarkedAdult(c),
        )
    }
}

/** Parses a bundle of installed addons and current profile settlement metadata from JSON. */
fun parseAddonBundle(o: JSONObject?): AddonBundle? {
    if (o == null) return null
    return AddonBundle(
        viewer = o.str("viewer"),
        stremioProfileId = o.str("stremioProfileId"),
        settled = o.optBoolean("settled", false),
        addons = parseAddons(o.optJSONArray("addons")),
    )
}

/** Parses an array of Stremio addon descriptor objects, normalizing legacy catalog extras and preserving null vs empty idPrefixes. */
fun parseAddons(arr: JSONArray?): List<AddonDescriptor> {
    if (arr == null) return emptyList()
    return (0 until arr.length()).mapNotNull { idx ->
        val a = arr.optJSONObject(idx) ?: return@mapNotNull null
        val manifest = a.optJSONObject("manifest") ?: a
        val id = manifest.str("id")
        val transportUrl = a.optText("transportUrl") ?: manifest.str("transportUrl")
        AddonDescriptor(
            transportUrl = transportUrl,
            id = id,
            name = manifest.optText("name") ?: id,
            types = manifest.nullableStringList("types").orEmpty(),
            idPrefixes = manifest.nullableStringList("idPrefixes"),
            resources = parseResources(manifest.optJSONArray("resources")),
            catalogs = parseCatalogs(manifest.optJSONArray("catalogs")),
            adult = titleMarkedAdult(manifest),
        )
    }
}

/**
 * True when [addon]'s first matching [resource] entry supports [type] and matches [id] against its `idPrefixes`,
 * matching `stremio-core` `Manifest::is_resource_supported`:
 * - Only the first resource entry with `name == resource` is inspected.
 * - Short resources (`!full`) inherit top-level [AddonDescriptor.types] and [AddonDescriptor.idPrefixes].
 * - Full resource objects (`full`) do not fall back to top-level `types` or `idPrefixes`
 *   (`types == null` matches nothing; `idPrefixes == null` matches all IDs).
 * - An empty `idPrefixes` list (`[]`) matches all IDs.
 */
fun addonServes(addon: AddonDescriptor, resource: String, type: String, id: String, allowAdultMeta: Boolean = false): Boolean {
    // Untargeted metadata repair and background stream warming have no verified adult title.
    if (addon.adult && !(allowAdultMeta && resource == "meta")) return false
    val r = addon.resources.firstOrNull { it.name == resource } ?: return false
    val types = if (r.full) r.types else addon.types
    val prefixes = if (r.full) r.idPrefixes else addon.idPrefixes
    if (types == null || type !in types) return false
    if (prefixes != null && prefixes.isNotEmpty() && prefixes.none { id.startsWith(it) }) return false
    return true
}

/**
 * Returns Home board catalogs matching Stremio Core's Board filter (addon declares a `catalog` or `meta`
 * resource; catalog has no required extras and does not declare `lastVideosIds` or `calendarVideosIds`),
 * preserving addon order up to [limit].
 */
fun boardCatalogs(addons: List<AddonDescriptor>, limit: Int = 30, allowAdult: Boolean = false): List<AddonCatalogRef> =
    addons.asSequence()
        .filter { addon -> addon.resources.any { it.name == "catalog" || it.name == "meta" } }
        .flatMap { addon ->
            addon.catalogs.asSequence().filter { allowAdult || !(addon.adult || it.adult) }
                .filter { catalog ->
                    catalog.extra.none {
                        it.isRequired || it.name == "lastVideosIds" || it.name == "calendarVideosIds"
                    }
                }
                .map { catalog -> AddonCatalogRef(addon, catalog) }
        }
        .take(limit.coerceAtLeast(0))
        .toList()

/** Returns searchable catalogs (supports "search" and requires no other extra), up to [limit]. */
fun searchCatalogs(addons: List<AddonDescriptor>, limit: Int = 20, ai: Boolean = true, allowAdult: Boolean = false): List<AddonCatalogRef> {
    val all = addons.asSequence()
        .flatMap { addon ->
            addon.catalogs.asSequence().filter { allowAdult || !(addon.adult || it.adult) }
                .filter { catalog ->
                    catalog.extra.any { it.name == "search" } &&
                        !catalog.extra.any { it.isRequired && it.name != "search" }
                }
                .map { catalog -> AddonCatalogRef(addon, catalog) }
        }
        .toList()
    // (REV 121: without the AI search lists, unless there's nothing else to search)
    val kept = if (ai) all else all.filterNot { com.notdxbi.dxbi.tv.ranking.veraAiCatalog(it.catalog.id, it.catalog.name) }.ifEmpty { all }
    return kept.take(limit.coerceAtLeast(0))
}

/**
 * Returns catalogs reachable in Discover (no required extras other than "genre", and a required genre has options
 * to start from: [discoverStartExtra]).
 */
fun discoverCatalogs(addons: List<AddonDescriptor>, allowAdult: Boolean = false): List<AddonCatalogRef> =
    addons.flatMap { addon ->
        addon.catalogs.filter { allowAdult || !(addon.adult || it.adult) }
            .map { c -> if (allowAdult) c else c.copy(extra = c.extra.map { e ->
                if (e.name == "genre") e.copy(options = e.options.filterNot(::adultGenre)) else e
            }) }
            .filter { catalog ->
                catalog.extra.none { it.isRequired && (it.name != "genre" || it.options.isEmpty()) }
            }
            .map { catalog -> AddonCatalogRef(addon, catalog) }
    }

/** Whether a catalog pages: it declares a `skip` extra (Stremio's core sends `skip` only then). */
fun catalogSupportsSkip(catalog: AddonCatalog?): Boolean = catalog?.extra?.any { it.name == "skip" } == true

/**
 * [extra] for opening [catalog] in Discover: a required genre that wasn't chosen defaults to its first option,
 * as Stremio's core does (a catalog that requires one answers nothing, or an error, without it).
 */
fun discoverStartExtra(catalog: AddonCatalog?, extra: List<Pair<String, String>>, allowAdult: Boolean = false): List<Pair<String, String>> {
    val genre = catalog?.extra?.firstOrNull { it.name == "genre" && it.isRequired } ?: return extra
    val first = genre.options.firstOrNull { allowAdult || !adultGenre(it) } ?: return extra
    if (extra.any { it.first == "genre" && it.second.isNotEmpty() }) return extra
    return extra.filterNot { it.first == "genre" } + ("genre" to first)
}

/** The key Discover's grid gives a title (`type:id`); a page that repeats one isn't shown twice. */
fun discoverItemKey(item: JSONObject): String =
    "${if (item.isNull("type")) "" else item.optString("type", "")}:${if (item.isNull("id")) "" else item.optString("id", "")}"

/**
 * Discover's pages in order (by skip) as one list, each `type:id` once (the first page that had it): an addon that
 * ignores `skip` sends page one again, and the grid keys its posters by `type:id`.
 */
fun mergeDiscoverPages(pages: Map<Int, List<JSONObject>>): List<JSONObject> {
    val seen = HashSet<String>()
    val out = ArrayList<JSONObject>()
    pages.toSortedMap().values.forEach { page -> page.forEach { if (seen.add(discoverItemKey(it))) out.add(it) } }
    return out
}

/** Whether [page] holds any title the [pages] before it don't: one that doesn't is the end (it's a repeat). */
fun discoverPageAddsNew(pages: Map<Int, List<JSONObject>>, page: List<JSONObject>): Boolean {
    val seen = pages.values.flatMapTo(HashSet()) { p -> p.map(::discoverItemKey) }
    return page.any { discoverItemKey(it) !in seen }
}

/** Percent-encodes UTF-8 bytes matching JS `encodeURIComponent` (spaces as `%20`, never `+`). */
internal fun pctEncode(value: String): String {
    val bytes = value.toByteArray(StandardCharsets.UTF_8)
    val sb = StringBuilder(bytes.size)
    for (b in bytes) {
        val u = b.toInt() and 0xFF
        val unescaped = (u in 'a'.code..'z'.code) ||
            (u in 'A'.code..'Z'.code) ||
            (u in '0'.code..'9'.code) ||
            u == '-'.code || u == '_'.code || u == '.'.code ||
            u == '!'.code || u == '~'.code || u == '*'.code ||
            u == '\''.code || u == '('.code || u == ')'.code
        if (unescaped) {
            sb.append(Char(u))
        } else {
            sb.append('%')
            sb.append(HEX_DIGITS[u ushr 4])
            sb.append(HEX_DIGITS[u and 0x0F])
        }
    }
    return sb.toString()
}

/**
 * Builds a Stremio addon resource URL from [transportUrl], preserving existing config path prefixes and query params
 * while stripping trailing `/manifest.json` and any `#fragment`. Returns null for invalid, non-HTTP(S), or legacy
 * `/stremio/v1` transport URLs.
 */
fun buildResourceUrl(
    transportUrl: String,
    resource: String,
    type: String,
    id: String,
    extra: List<Pair<String, String>> = emptyList(),
): String? {
    if (resource.isEmpty() || type.isEmpty() || id.isEmpty()) return null
    val base = transportUrl.trim().toHttpUrlOrNull() ?: return null
    if (base.scheme != "http" && base.scheme != "https") return null

    var prefix = base.encodedPath
    if (prefix.trimEnd('/').endsWith("/stremio/v1", ignoreCase = true)) return null
    if (prefix.endsWith("/manifest.json", ignoreCase = true)) {
        prefix = prefix.dropLast("/manifest.json".length)
    }
    prefix = prefix.trimEnd('/')

    val corePath = "$prefix/${pctEncode(resource)}/${pctEncode(type)}/${pctEncode(id)}"
    val fullPath = if (extra.isEmpty()) {
        "$corePath.json"
    } else {
        val extraSegment = extra.joinToString("&") { (k, v) -> "${pctEncode(k)}=${pctEncode(v)}" }
        "$corePath/$extraSegment.json"
    }

    return base.newBuilder()
        .fragment(null)
        .encodedPath(fullPath)
        .build()
        .toString()
}

/** Builds a Stremio Discover deep-link hash for [transportUrl], [type], and [catalogId]. */
fun discoverLink(transportUrl: String, type: String, catalogId: String): String =
    "#/discover/${pctEncode(transportUrl)}/${pctEncode(type)}/${pctEncode(catalogId)}"

/** Builds the Home layout storage key for a catalog row. */
fun catalogKey(addonId: String, type: String, catalogId: String): String =
    "$addonId/$type/$catalogId"

/** Decodes HTML entities (`&amp;`, `&lt;`, `&gt;`, `&quot;`, `&apos;`, `&nbsp;`, numeric/hex) with surrogate-pair safety. */
fun decodeHtmlEntities(s: String?): String? {
    if (s == null || '&' !in s) return s
    return HTML_ENTITY_RE.replace(s) { match ->
        val all = match.value
        val k = match.groupValues[1].lowercase(Locale.ROOT)
        if (!k.startsWith('#')) {
            VERA_ENTITIES[k] ?: all
        } else {
            val n = if (k.startsWith("#x")) k.substring(2).toIntOrNull(16) else k.substring(1).toIntOrNull(10)
            if (n != null && n > 0 && n < 0x110000) String(Character.toChars(n)) else all
        }
    }
}

/** Returns the first candidate that represents a non-negative whole integer (0 counts for specials), else null. */
fun epNum(vararg xs: Any?): Int? {
    for (x in xs) {
        val n: Int? = when (x) {
            is Int -> x.takeIf { it >= 0 }
            is Long -> if (x in 0L..Int.MAX_VALUE.toLong()) x.toInt() else null
            is Number -> {
                val d = x.toDouble()
                if (d.isFinite() && d >= 0.0 && d % 1.0 == 0.0 && d <= Int.MAX_VALUE.toDouble()) d.toInt() else null
            }
            is String -> {
                val trimmed = x.trim()
                if (trimmed.isEmpty() || trimmed.endsWith('d', ignoreCase = true) || trimmed.endsWith('f', ignoreCase = true)) {
                    null
                } else {
                    val d = trimmed.toDoubleOrNull()
                    if (d != null && d.isFinite() && d >= 0.0 && d % 1.0 == 0.0 && d <= Int.MAX_VALUE.toDouble()) d.toInt() else null
                }
            }
            else -> null
        }
        if (n != null) return n
    }
    return null
}

/** Sanitizes an addon display name for diagnostics, matching `dxbi-engine.js` `sanitizeAddonName`. */
fun sanitizeAddonName(raw: String?): String {
    val named = raw ?: ""
    val valid = named.length <= 40 &&
        named.trim().isNotEmpty() &&
        named.all { ch ->
            ch in 'a'..'z' || ch in 'A'..'Z' || ch in '0'..'9' || ch in " .|&()'+:-"
        }
    return if (valid) named else "an addon"
}

private fun linksOf(links: JSONArray?, category: String): List<String> {
    if (links == null) return emptyList()
    return (0 until links.length()).mapNotNull { idx ->
        val l = links.optJSONObject(idx) ?: return@mapNotNull null
        if (l.optText("category") != category) return@mapNotNull null
        decodeHtmlEntities(l.str("name"))
    }
}

private fun imdbOf(links: JSONArray?): String? {
    if (links == null) return null
    for (idx in 0 until links.length()) {
        val l = links.optJSONObject(idx) ?: continue
        if (l.optText("category") == "imdb") {
            return l.optText("name")
        }
    }
    return null
}

private fun JSONObject.stringArrayAny(vararg keys: String): List<String> {
    for (key in keys) {
        val list = stringOrNumberList(key)
        if (list.isNotEmpty()) return list
    }
    return emptyList()
}

/** Converts a raw meta object into the compact preview JSON produced by `dxbi-engine.js` `preview(m)`. */
fun previewJson(m: JSONObject): JSONObject {
    val links = m.optJSONArray("links")
    val genreLinks = linksOf(links, "Genres")
    val genres = if (genreLinks.isNotEmpty()) {
        genreLinks
    } else {
        m.stringArrayAny("genres", "genre").mapNotNull { decodeHtmlEntities(it) }
    }
    val trailer = m.optJSONArray("trailerStreams")?.optJSONObject(0)?.optText("ytId")
    val imdb = m.optText("imdbRating") ?: imdbOf(links)
    val description = decodeHtmlEntities(m.optText("description"))?.takeIf { it.isNotEmpty() }

    return JSONObject()
        .put("id", m.str("id"))
        .put("type", m.str("type"))
        .put("name", m.str("name"))
        .put("poster", m.optText("poster") ?: JSONObject.NULL)
        .put("background", m.optText("background") ?: JSONObject.NULL)
        .put("logo", m.optText("logo") ?: JSONObject.NULL)
        .put("shape", m.optText("posterShape") ?: "poster")
        .put("year", m.optText("releaseInfo") ?: JSONObject.NULL)
        .put("runtime", m.optText("runtime") ?: JSONObject.NULL)
        .put("imdb", imdb ?: JSONObject.NULL)
        .put("genres", JSONArray(genres))
        .put("description", description ?: JSONObject.NULL)
        .put("inLibrary", m.optBoolean("inLibrary", false))
        .put("watched", m.optBoolean("watched", false))
        .put("trailer", trailer ?: JSONObject.NULL)
        // (what a card doesn't draw but its list goes by: filterItems)
        .apply { if (titleMarkedAdult(m)) put("adult", true) }
}

/** Converts a raw addon `/meta/...json` `meta` object into `dxbi-engine.js` `views.meta_details` JSON for `Details.from`. */
fun metaJsonToDetailsJson(meta: JSONObject, vera: VeraTitle? = null): JSONObject {
    val links = meta.optJSONArray("links")
    val preview = previewJson(meta)
    if (preview.isNull("trailer")) {
        meta.optJSONArray("trailers")?.optJSONObject(0)?.optText("source")?.let {
            preview.put("trailer", it)
        }
    }

    val cast = linksOf(links, "Cast").ifEmpty {
        meta.stringArrayAny("cast").mapNotNull { decodeHtmlEntities(it) }
    }
    val directors = linksOf(links, "Directors").ifEmpty {
        meta.stringArrayAny("directors", "director").mapNotNull { decodeHtmlEntities(it) }
    }

    val videosOut = JSONArray()
    val rawVideos = meta.optJSONArray("videos")
    if (rawVideos != null) {
        for (idx in 0 until rawVideos.length()) {
            val v = rawVideos.optJSONObject(idx) ?: continue
            val vidId = v.str("id")
            val seriesInfo = v.optJSONObject("seriesInfo")
            val seasonFromId = SEASON_FROM_ID_RE.find(vidId)?.groupValues?.get(1)
            val episodeFromId = EPISODE_FROM_ID_RE.find(vidId)?.groupValues?.get(1)
            val season = epNum(v.optOrNull("season"), seriesInfo?.optOrNull("season"), seasonFromId)
            val episode = epNum(v.optOrNull("episode"), v.optOrNull("number"), seriesInfo?.optOrNull("episode"), episodeFromId)
            val rawProgress = v.optOrNull("progress")
            val progress = when {
                rawProgress == null || rawProgress == false || rawProgress == "" -> JSONObject.NULL
                rawProgress is Number && rawProgress.toDouble() == 0.0 -> JSONObject.NULL
                else -> rawProgress
            }
            videosOut.put(
                JSONObject()
                    .put("id", vidId)
                    .put("title", v.optText("title") ?: v.optText("name") ?: "")
                    .put("season", season ?: JSONObject.NULL)
                    .put("episode", episode ?: JSONObject.NULL)
                    .put("thumbnail", v.optText("thumbnail") ?: JSONObject.NULL)
                    .put("released", v.optText("released") ?: JSONObject.NULL)
                    .put("overview", v.optText("overview") ?: v.optText("description") ?: JSONObject.NULL)
                    .put("watched", v.optBoolean("watched", false))
                    .put("progress", progress)
                    .put("upcoming", v.optBoolean("upcoming", false)),
            )
        }
    }

    preview.put("status", meta.optText("status") ?: JSONObject.NULL)
    preview.put("released", meta.optText("released") ?: JSONObject.NULL)
    preview.put("cast", JSONArray(cast))
    preview.put("directors", JSONArray(directors))
    preview.put("videos", videosOut)
    meta.optJSONArray(VeraTitleIdentity.KEY)?.let { preview.put(VeraTitleIdentity.KEY, it) }

    val metaId = meta.optText("id")
    val selected = if (metaId != null) {
        JSONObject().put(
            "metaPath",
            JSONObject()
                .put("resource", "meta")
                .put("type", meta.str("type"))
                .put("id", metaId),
        )
    } else {
        JSONObject.NULL
    }

    val veraJson = if (vera != null) {
        JSONObject()
            .put("block", vera.block)
            .put("viewer", vera.viewer)
            .put("hidden", vera.hidden)
            .put("allowed", vera.allowed)
            .put("canAllow", vera.canAllow)
    } else {
        JSONObject.NULL
    }

    return JSONObject()
        .put("selected", selected)
        .put("state", "Ready")
        .put("vera", veraJson)
        .put("meta", preview)
        .put("resume", JSONObject.NULL)
        .put("streams", JSONArray())
}
