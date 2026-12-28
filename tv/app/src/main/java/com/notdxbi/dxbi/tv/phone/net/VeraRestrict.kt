package com.notdxbi.dxbi.tv.phone.net

import com.notdxbi.dxbi.tv.phone.VeraTitle
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

data class RulesSnapshot(
    val viewerId: String,
    val viewerName: String,
    val stremioId: String,
    val kidsAge: Int,
    val unlocked: Boolean,
    val canAllow: Boolean,
    val hidden: Set<String>,
    val allowed: Set<String>,
    val adultContent: Boolean = false,
) {
    companion object {
        private fun parseKeySet(arr: JSONArray?): Set<String> {
            if (arr == null) return emptySet()
            val out = LinkedHashSet<String>(arr.length())
            for (i in 0 until arr.length()) {
                if (arr.isNull(i)) continue
                when (val item = arr.opt(i)) {
                    is String -> if (item.isNotEmpty()) out.add(item)
                    is JSONObject -> {
                        val key = if (item.isNull("key")) "" else item.optString("key", "")
                        if (key.isNotEmpty()) {
                            out.add(key)
                        } else {
                            val type = if (item.isNull("type")) "" else item.optString("type", "")
                            val id = if (item.isNull("id")) "" else item.optString("id", "")
                            if (type.isNotEmpty() && id.isNotEmpty()) out.add("$type:$id")
                        }
                    }
                }
            }
            return out
        }

        fun fromJson(o: JSONObject?): RulesSnapshot? {
            if (o == null) return null
            val viewerId = if (o.isNull("viewerId")) "" else o.optString("viewerId", "")
            if (viewerId.isEmpty()) return null
            val viewerName = if (o.isNull("viewerName")) "" else o.optString("viewerName", "")
            val stremioId = if (o.isNull("stremioId")) "" else o.optString("stremioId", "")
            val kidsAge = if (o.isNull("kidsAge")) 0 else o.optInt("kidsAge", 0)
            return RulesSnapshot(
                viewerId = viewerId,
                viewerName = viewerName,
                stremioId = stremioId,
                kidsAge = kidsAge,
                unlocked = o.optBoolean("unlocked", false),
                canAllow = o.optBoolean("canAllow", false),
                hidden = parseKeySet(o.optJSONArray("hidden")),
                allowed = parseKeySet(o.optJSONArray("allowed")),
                adultContent = kidsAge <= 0 && o.optBoolean("adultContent", false),
            )
        }
    }
}

sealed interface AgeState {
    data object Unknown : AgeState
    data object Unrated : AgeState
    data class Rated(val age: Int) : AgeState
}

val KID_GENRES = Regex("^(family|kids|children)$", RegexOption.IGNORE_CASE)
val GROWN_GENRES = Regex("^(horror|thriller|crime|war|mystery|reality(-tv)?|talk(-show)?|news|erotic|adult|film-noir)$", RegexOption.IGNORE_CASE)

private val ADULT_GENRE = Regex("^(adult|hentai|porn|porno|pornography|pornographic|xxx|nsfw)$", RegexOption.IGNORE_CASE)
internal fun adultGenre(name: String): Boolean = ADULT_GENRE.matches(name.trim())
private val ADULT_CERT = Regex("^(xxx|rx)$", RegexOption.IGNORE_CASE)

/**
 * Whether an addon's own answer says a title is adult: a flag, an adult genre or an adult certificate
 * (`veraAdultTitleMarked` in vera/core/adult-safety.js, AdultSafetySpec.lean section 13).
 */
fun titleMarkedAdult(m: JSONObject): Boolean {
    if (m.opt("adult") == true || m.opt("isAdult") == true || m.optJSONObject("behaviorHints")?.opt("adult") == true) return true
    // (Stremio's core hands genres on as links; an addon gives text or { id, name })
    for (key in listOf("genres", "genre", "links")) {
        if (key != "links") {
            val scalar = m.opt(key)
            val name = if (scalar is JSONObject) scalar.opt("name") else scalar
            if (name is String && adultGenre(name)) return true
        }
        val list = m.optJSONArray(key) ?: continue
        for (i in 0 until list.length()) {
            val g = list.opt(i)
            if (key == "links" && (g as? JSONObject)?.opt("category") != "Genres") continue
            val name = (if (g is JSONObject) g.opt("name") else g) as? String ?: continue
            if (adultGenre(name)) return true
        }
    }
    return listOf("certification", "rated").any { k -> (m.opt(k) as? String)?.let { ADULT_CERT.matches(it.trim()) } == true }
}

private val US_RATINGS = mapOf(
    "G" to 0,
    "PG" to 8,
    "PG-13" to 13,
    "R" to 17,
    "NC-17" to 18,
    "TV-Y" to 0,
    "TV-Y7" to 7,
    "TV-Y7-FV" to 7,
    "TV-G" to 0,
    "TV-PG" to 8,
    "TV-14" to 14,
    "TV-MA" to 17,
    "NR" to null,
)

private val UK_RATINGS = mapOf(
    "U" to 0,
    "UC" to 0,
    "PG" to 8,
    "12" to 12,
    "12A" to 12,
    "15" to 15,
    "18" to 18,
    "R18" to 18,
    "R18+" to 18,
)

private val KITSU_RATINGS = mapOf(
    "G" to 0,
    "PG" to 10,
    "R" to 17,
    "R18" to 18,
)

private val WORD_ZERO_RE = Regex("\\b0\\b")
private val TWO_DIGITS_RE = Regex("(\\d{1,2})")

/** Converts a content rating certificate into its youngest target age, matching `dxbi.plugin.js` `ratingAge`. */
fun ratingAge(system: String, label: String?): Int? {
    val l = (label ?: "").trim().uppercase(Locale.ROOT)
    if (l.isEmpty()) return null
    return when (system) {
        "us" -> US_RATINGS[l]
        "uk" -> UK_RATINGS[l]
        "kitsu" -> KITSU_RATINGS[l]
        else -> {
            if (l == "L" || WORD_ZERO_RE.containsMatchIn(l)) 0
            else TWO_DIGITS_RE.find(l)?.groupValues?.get(1)?.toIntOrNull()
        }
    }
}

/**
 * Evaluates whether a title may be shown (`true`), must be blocked (`false`), or is still unknown (`null`).
 * Fails closed (`null`) when rules are missing, belong to a different viewer, or rating/genre info is incomplete.
 */
fun verdict(
    rules: RulesSnapshot?,
    expectedViewer: String?,
    type: String,
    id: String,
    age: AgeState,
    genres: List<String>?,
): Boolean? {
    if (rules == null || (expectedViewer != null && rules.viewerId != expectedViewer)) return null
    val key = "$type:$id"
    if (key in rules.hidden) return false
    if (rules.kidsAge <= 0 || key in rules.allowed) return true
    return when (age) {
        is AgeState.Unknown -> null
        is AgeState.Rated -> age.age <= rules.kidsAge
        is AgeState.Unrated -> {
            if (genres == null) null
            else genres.any { KID_GENRES.matches(it) } && genres.none { GROWN_GENRES.matches(it) }
        }
    }
}

/** Computes a title page's restriction/action state matching `dxbi.plugin.js` `veraTitle`. */
fun titleState(
    rules: RulesSnapshot?,
    expectedViewer: String?,
    type: String,
    id: String,
    age: AgeState,
    genres: List<String>?,
): VeraTitle {
    if (rules == null || (expectedViewer != null && rules.viewerId != expectedViewer)) {
        return VeraTitle("pending", "", hidden = false, allowed = false, canAllow = false)
    }
    val kids = rules.kidsAge > 0 && !rules.unlocked
    val v = if (kids) verdict(rules, expectedViewer, type, id, age, genres) else true
    val key = "$type:$id"
    // ("hidden": the kids profile hid it itself, so Allow with PIN can't let it through; Unhide can)
    val block = when (v) {
        true -> "no"
        false -> if (key in rules.hidden) "hidden" else "yes"
        null -> "pending"
    }
    return VeraTitle(
        block = block,
        viewer = rules.viewerName,
        hidden = key in rules.hidden,
        allowed = key in rules.allowed,
        canAllow = rules.canAllow,
    )
}

data class FilterResult(
    val kept: List<JSONObject>,
    val pending: List<Triple<String, String, List<String>?>>,
)

/**
 * Filters a list of title JSON objects against [rules], failing closed when rules are missing or mismatched
 * and collecting items with `null` verdicts in [FilterResult.pending] so callers can resolve missing ratings/genres.
 * With 18+ off a title marked adult is never kept, whatever its rating and whatever a parent allowed
 * (AdultSafetySpec.lean section 13): [previewJson] keeps the mark of the addon's answer for this.
 */
fun filterItems(
    rules: RulesSnapshot?,
    expectedViewer: String?,
    items: List<JSONObject>,
    ageLookup: (String, String) -> AgeState,
    genreLookup: (JSONObject) -> List<String>?,
): FilterResult {
    if (rules == null || (expectedViewer != null && rules.viewerId != expectedViewer)) {
        return FilterResult(emptyList(), emptyList())
    }
    val kept = ArrayList<JSONObject>(items.size)
    val pending = ArrayList<Triple<String, String, List<String>?>>()
    for (item in items) {
        if (!rules.adultContent && titleMarkedAdult(item)) continue
        val type = if (item.isNull("type")) "" else item.optString("type", "")
        val id = if (item.isNull("id")) "" else item.optString("id", "")
        if (type.isBlank() || id.isBlank()) {
            kept.add(item)
            continue
        }
        val key = "$type:$id"
        if (key in rules.hidden) continue
        if (rules.kidsAge <= 0 || key in rules.allowed) {
            kept.add(item)
            continue
        }
        val age = ageLookup(type, id)
        val genres = if (age is AgeState.Rated) null else genreLookup(item)
        when (verdict(rules, expectedViewer, type, id, age, genres)) {
            true -> kept.add(item)
            null -> pending.add(Triple(type, id, genres))
            false -> Unit
        }
    }
    return FilterResult(kept, pending)
}
