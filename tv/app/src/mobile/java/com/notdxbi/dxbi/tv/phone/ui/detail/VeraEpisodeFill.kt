package com.notdxbi.dxbi.tv.phone.ui.detail

import com.notdxbi.dxbi.tv.phone.Video
import com.notdxbi.dxbi.tv.phone.net.VeraAboutClient
import org.json.JSONObject
import kotlin.math.abs

// A series' episodes with TVDB's names and pictures where its addon has none (VeraSeriesPage.kt). Kept free of
// Compose for the JVM tests (VeraEpisodeFillTest.kt).

internal class VeraTvdbEpisode(val name: String?, val image: String?, val aired: String?)

/** phone.veraTvdbEpisodes' answer ("season:episode" -> name, image, aired) */
internal fun veraTvdbEpisodes(o: JSONObject?): Map<String, VeraTvdbEpisode> {
    if (o == null) return emptyMap()
    val out = HashMap<String, VeraTvdbEpisode>(o.length())
    o.keys().forEach { k ->
        val e = o.optJSONObject(k) ?: return@forEach
        fun str(key: String) = if (e.isNull(key)) null else e.optString(key).takeIf { it.isNotBlank() }
        out[k] = VeraTvdbEpisode(str("name"), str("image")?.takeIf { it.startsWith("https://") }, str("aired"))
    }
    return out
}

/** An episode with no name of its own ("", "Episode 12"…): TVDB's is asked for */
internal fun veraEpisodeUnnamed(v: Video): Boolean = v.title.isBlank() || VeraAboutClient.veraPlaceholderEpisodeName(v.title)

/**
 * TVDB's episode for [v]: the same season and number, and (both dated) aired within two days of each other
 * (time zones move a date by one): else the numbering isn't the same and nothing of TVDB's is used.
 */
internal fun veraTvdbMatch(v: Video, eps: Map<String, VeraTvdbEpisode>?): VeraTvdbEpisode? {
    val season = v.season ?: return null
    val number = v.episode ?: return null
    val e = eps?.get("$season:$number") ?: return null
    val ours = isoDay(v.released)
    val theirs = isoDay(e.aired)
    if (ours != null && theirs != null && abs(ours - theirs) > 2) return null
    return e
}

private val ISO_DAY_RE = Regex("^(\\d{4})-(\\d{2})-(\\d{2})")

/** "2023-10-11…" as a day number (java.time needs Android 8; phones from Android 7 are supported) */
internal fun isoDay(s: String?): Long? {
    val m = ISO_DAY_RE.find(s ?: return null) ?: return null
    val (yr, mo, d) = m.destructured
    var y = yr.toLong()
    val month = mo.toLong()
    val day = d.toLong()
    if (month !in 1..12 || day !in 1..31) return null
    // (days from civil: Howard Hinnant's algorithm)
    if (month <= 2) y -= 1
    val era = Math.floorDiv(y, 400L)
    val yoe = y - era * 400
    val doy = (153 * (if (month > 2) month - 3 else month + 9) + 2) / 5 + day - 1
    val doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
    return era * 146097 + doe - 719468
}

/** [v] with TVDB's name when it has none, and TVDB's picture when it has none at all */
internal fun veraEpisodeFilled(v: Video, eps: Map<String, VeraTvdbEpisode>?): Video {
    val e = veraTvdbMatch(v, eps) ?: return v
    val name = e.name?.takeIf { veraEpisodeUnnamed(v) }
    val thumb = e.image?.takeIf { v.thumbnail == null }
    return if (name == null && thumb == null) v else v.copy(title = name ?: v.title, thumbnail = thumb ?: v.thumbnail)
}
