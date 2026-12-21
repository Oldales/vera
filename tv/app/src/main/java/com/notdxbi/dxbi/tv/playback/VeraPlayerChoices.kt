package com.notdxbi.dxbi.tv.playback

import org.json.JSONObject
import com.notdxbi.dxbi.tv.LateSubtitle

/**
 * Vera: what the player menus offer, worked out the same way for the remote's ([PlayerControls]) and a
 * phone's ([PhoneControls]): the Quality list and how subtitles are named and ranked. No Android views
 * here, so the unit tests run it as it is.
 */

/** One Quality row: another stream for this episode (dxbi.plugin.js's veraStreamChoices, one per resolution) */
data class VeraQuality(
    /** The page's player link: what PlaybackBus.veraSwitch hands back with the close */
    val link: String,
    val label: String,
    val detail: String,
    val current: Boolean,
    val res: Int = 0,
    val mbps: Double = 0.0,
)

object VeraQualities {
    /** The stream's "qualities" (dxbi-tv.js), best first; rows without a link or a name are left out */
    fun parse(stream: JSONObject?): List<VeraQuality> = stream?.optJSONArray("qualities")?.let { a ->
        (0 until a.length()).mapNotNull { a.optJSONObject(it) }.map {
            VeraQuality(it.optString("link"), it.optString("label"), it.optString("detail"), it.optBoolean("current"),
                it.optInt("res", 0), it.optDouble("mbps", 0.0).takeIf { m -> m.isFinite() && m > 0 } ?: 0.0)
        }.filter { it.link.isNotEmpty() && it.label.isNotEmpty() }
    }.orEmpty()

    /** Quality shows only when there's another stream to switch to */
    fun canSwitch(list: List<VeraQuality>) = list.size > 1

    /** What's under a quality's name on a TV: the page's detail ("Ready to play · 4.2 GB · Torrentio"), then its bitrate */
    fun detail(q: VeraQuality): String = listOfNotNull(
        q.detail.trim().takeIf { it.isNotEmpty() },
        if (q.mbps > 0) "%.1f".format(java.util.Locale.ROOT, q.mbps).removeSuffix(".0") + " Mbps" else null,
    ).joinToString(" · ")
}

/** A subtitle as the menus rank it */
interface VeraSubtitleInfo {
    val lang: String?
    val label: String?
    /** [VeraSubtitles.IN_FILE], [VeraSubtitles.WITH_STREAM] or [VeraSubtitles.FROM_ADDON] */
    val source: Int
    /** "Forced" (signs and foreign lines only) */
    val forced: Boolean
}

object VeraSubtitles {
    const val IN_FILE = 0
    const val WITH_STREAM = 1
    const val FROM_ADDON = 2
    val SOURCE_NAMES = listOf("In the file", "With this stream", "From a subtitle addon")

    /** Where a subtitle came from, by the id the player gave its file (PlayerHooks.subtitleId: "stream:3",
     *  "addon:7"; one that came later: "addon:late:…"); the video's own tracks have none of these */
    fun sourceOf(id: String?) = when {
        id == null -> IN_FILE
        id.contains("stream:") -> WITH_STREAM
        id.contains("addon:") -> FROM_ADDON
        else -> IN_FILE
    }

    /** Where a subtitle that came after the player opened is from (its "source": "stream" or an addon's) */
    fun lateSource(source: String) = if (source == "stream") WITH_STREAM else FROM_ADDON

    /** The id PlayerActivity gives a subtitle that came later, once it's added to the video */
    fun lateId(sub: LateSubtitle) = "${sub.source}:late:${sub.url.hashCode()}"

    /** A subtitle that came later and is in the video already (listed with the video's tracks, not again) */
    fun alreadyAttached(sub: LateSubtitle, attachedIds: Set<String>): Boolean {
        val sid = lateId(sub)
        return attachedIds.any { it == sid || it.endsWith(":$sid") }
    }

    fun sameLanguage(a: String?, b: String?): Boolean {
        if (a.isNullOrEmpty() || b.isNullOrEmpty()) return false
        fun iso3(x: String) = try { java.util.Locale.forLanguageTag(x).isO3Language } catch (_: Exception) { x }.lowercase()
        return a.equals(b, ignoreCase = true) || iso3(a) == iso3(b)
    }

    /** A subtitle in [lang]: tagged so, or untagged and named so ("English", "English SDH"; files often leave
     *  their one subtitle track untagged) */
    fun inLanguage(c: VeraSubtitleInfo, lang: String?): Boolean {
        if (lang.isNullOrEmpty()) return false
        if (sameLanguage(c.lang, lang)) return true
        if (!c.lang.isNullOrEmpty()) return false
        val name = java.util.Locale.forLanguageTag(lang).getDisplayLanguage(java.util.Locale.ENGLISH)
            .takeIf { it.isNotEmpty() && !it.equals(lang, ignoreCase = true) } ?: return false
        return Regex("""^\W*${Regex.escape(name)}\b""", RegexOption.IGNORE_CASE).containsMatchIn(c.label.orEmpty())
    }

    /** A subtitle as its language ("English"), else its own name */
    fun label(lang: String?, label: String?): String =
        lang?.let { java.util.Locale.forLanguageTag(it).displayLanguage }?.takeIf { it.isNotEmpty() }
            ?: label?.trim()?.takeIf { it.isNotEmpty() } ?: "Subtitles"

    /** What else its name says, then where it's from ("Full · In the file"; a bare number, as addons count
     *  their files, says nothing) */
    fun detail(lang: String?, label: String?, source: Int): String {
        val name = label(lang, label)
        val extra = label?.trim()?.let { l -> if (l.startsWith(name, ignoreCase = true)) l.substring(name.length) else l }
            ?.trim(' ', '·', '-', '(', ')', ',')?.takeIf { it.isNotEmpty() && !it.all(Char::isDigit) && !it.equals(name, ignoreCase = true) }
            ?.replaceFirstChar { it.uppercase() }
        return listOfNotNull(extra, SOURCE_NAMES.getOrElse(source) { SOURCE_NAMES[IN_FILE] }).joinToString(" · ")
    }

    /** The viewer's languages, most wanted first, each once: in the order given (the one last chosen for
     *  this title, Stremio's subtitles language and its second choice, the audio language, the device's) */
    fun preferredLanguages(vararg wanted: String?): List<String> {
        val out = mutableListOf<String>()
        wanted.filterNotNull().filter { it.isNotEmpty() }.forEach { l -> if (out.none { sameLanguage(it, l) }) out += l }
        return out
    }

    private val SIGNS_LABEL = Regex("""\b(signs?|songs?|forced)\b|\bs\s*&\s*s\b""", RegexOption.IGNORE_CASE)
    private val FULL_LABEL = Regex("""\b(full|dialog(ue)?s?)\b""", RegexOption.IGNORE_CASE)

    /** A signs-only subtitle (signs, songs and foreign lines, not the dialogue): marked forced, or named so
     *  ("Signs & Songs", "English (Forced)", "S&S") without also saying it is full ("Full + Songs",
     *  "Signs & Dialogue") */
    fun isSigns(c: VeraSubtitleInfo): Boolean {
        if (c.forced) return true
        val label = c.label.orEmpty()
        return SIGNS_LABEL.containsMatchIn(label) && !FULL_LABEL.containsMatchIn(label)
    }

    /** The subtitle most likely in sync (PhoneControls.bestSubtitleChoice's order): the language [wanted], else
     *  [second]; not a signs-only one; with [automatic] (no press) one the player has already (a subtitle that
     *  came later is added by rebuilding the video: [isLate]); the file's own before the stream's before addons' */
    fun <T : VeraSubtitleInfo> best(all: List<T>, wanted: String?, second: String?, automatic: Boolean, isLate: (T) -> Boolean): T? =
        all.sortedWith(compareBy<T>(
            { if (wanted != null && sameLanguage(it.lang, wanted)) 0 else if (second != null && sameLanguage(it.lang, second)) 1 else 2 },
            { if (isSigns(it)) 1 else 0 },
            { if (automatic && isLate(it)) 1 else 0 },
            { it.source },
        )).firstOrNull()

    private fun rank(c: VeraSubtitleInfo, langs: List<String>) =
        langs.indexOfFirst { sameLanguage(c.lang, it) }.let { if (it < 0) langs.size else it }

    /** Subtitles' top three: the best of each wanted language (in [langs]' order), then the next best; one per
     *  language and place (the file's own, the stream's, an addon's: addons often send one language many
     *  times, the rest are under All subtitles) */
    fun <T : VeraSubtitleInfo> top(all: List<T>, langs: List<String>, max: Int = 3): List<T> {
        val sorted = all.sortedWith(compareBy<T>(
            { rank(it, langs) },
            { if (isSigns(it)) 1 else 0 },
            { it.source },
        )).distinctBy { (it.lang ?: label(it.lang, it.label)) + "|" + it.source }
        val out = mutableListOf<T>()
        for (l in langs.indices) sorted.firstOrNull { rank(it, langs) == l }?.let { if (out.size < max) out += it }
        for (t in sorted) if (out.size < max && t !in out && rank(t, langs) < langs.size) out += t
        if (out.isEmpty()) out += sorted.take(max)
        return out.sortedWith(compareBy({ rank(it, langs) }, { sorted.indexOf(it) }))
    }

    /** Every subtitle by language (the viewer's first, then by name; "Other" when it's not known), each
     *  language's by where it came from; the same name from the same place again gets a number (" 2") */
    fun <T : VeraSubtitleInfo> byLanguage(all: List<T>, langs: List<String>): List<Pair<String, List<Pair<T, String>>>> =
        all.groupBy { c -> c.lang?.let { l -> java.util.Locale.forLanguageTag(l).displayLanguage }?.takeIf { it.isNotEmpty() } ?: "Other" }
            .toList().sortedWith(compareBy({ (_, ts) -> rank(ts.first(), langs) }, { it.first }))
            .map { (language, choices) ->
                val seen = HashMap<String, Int>()
                language to choices.sortedBy { it.source }.map { c ->
                    val key = label(c.lang, c.label) + "|" + detail(c.lang, c.label, c.source)
                    val n = (seen[key] ?: 0) + 1
                    seen[key] = n
                    c to (if (n > 1) " $n" else "")
                }
            }

    /**
     * Vertical translation (px, `<= 0`) to lift the subtitle overlay above the bottom controls bar
     * only by the amount the controls actually overlap the visible video rect. In portrait 16:9 Fit
     * there is ample letterbox below the video, so lift is 0 and subtitles stay at the bottom of
     * the video instead of jumping onto the center Play/Pause button.
     */
    fun liftPx(playerHeightPx: Int, subBottomPx: Int, barHeightPx: Float): Float {
        if (playerHeightPx <= 0 || subBottomPx <= 0 || barHeightPx <= 0f) return 0f
        val belowVideoPx = (playerHeightPx - subBottomPx).coerceAtLeast(0).toFloat()
        val overlapPx = (barHeightPx - belowVideoPx).coerceAtLeast(0f)
        return -overlapPx
    }
}
