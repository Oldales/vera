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
    /** A TV can be handed a stream of this quality (the plugin's isCastableStream) */
    val castable: Boolean = true,
    /** On a TV: how this stream plays there ("Plays directly on TV"); "" while that isn't known */
    val note: String = "",
)

object VeraQualities {
    /** The stream's "qualities" (dxbi-tv.js), best first; rows without a link or a name are left out */
    fun parse(stream: JSONObject?): List<VeraQuality> = stream?.optJSONArray("qualities")?.let { a ->
        (0 until a.length()).mapNotNull { a.optJSONObject(it) }.map {
            VeraQuality(it.optString("link"), it.optString("label"), it.optString("detail"), it.optBoolean("current"),
                it.optInt("res", 0), it.optDouble("mbps", 0.0).takeIf { m -> m.isFinite() && m > 0 } ?: 0.0,
                it.optBoolean("castable", true))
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
    /** Closed captions / SDH / hearing-impaired flag from the container or player */
    val caption: Boolean get() = false
    /** Comes from the other copy lending Borrow Audio */
    val borrowed: Boolean get() = false
}

/** The audio that plays, next to the viewer's subtitle language */
enum class SpokenAudio { MINE, FOREIGN, UNKNOWN }

/** "Subtitles when a video starts" (vera/playback/subtitle-start.js, SubtitleAutoSpec.lean): which audio is in the
 *  viewer's language */
object VeraSubtitleStart {
    private val NO_LANGUAGE = Regex("und|mul|mis|zxx|xx|q[a-t][a-z]")
    private val NORWEGIAN = setOf("nb", "nob", "nn", "nno", "no", "nor")

    /** The spoken language behind a track's tag, without its region ("en-US" and "eng" are both English); ""
     *  for a tag that doesn't name one (undetermined, several, none) */
    fun spoken(tag: String?): String {
        val clean = tag.orEmpty().trim()
        val base = VeraSubtitles.playerCode(clean) ?: clean.lowercase(java.util.Locale.ROOT).split('-', '_').first()
        return when {
            !Regex("[a-z]{2,3}").matches(base) || NO_LANGUAGE.matches(base) -> ""
            base == "pb" -> "por"
            base in NORWEGIAN -> "nor"
            base == "cn" -> "yue" // TMDB's own code for Cantonese
            else -> VeraSubtitles.iso3(base)
        }
    }

    /** A track that doesn't say its language counts as the one the title was made in, when that's known */
    fun audio(subtitleLanguage: String?, trackLanguage: String?, originalLanguage: String?): SpokenAudio {
        val mine = spoken(subtitleLanguage)
        val audio = spoken(trackLanguage).ifEmpty { spoken(originalLanguage) }
        return when {
            mine.isEmpty() || audio.isEmpty() -> SpokenAudio.UNKNOWN
            mine == audio -> SpokenAudio.MINE
            else -> SpokenAudio.FOREIGN
        }
    }
}

object VeraSubtitles {
    const val IN_FILE = 0
    const val WITH_STREAM = 1
    const val FROM_ADDON = 2
    const val FROM_OTHER_COPY = 3
    val SOURCE_NAMES = listOf("In the file", "With this stream", "From a subtitle addon", "From another copy")

    /** Where a subtitle came from, by the id the player gave its file (PlayerHooks.subtitleId: "stream:3",
     *  "addon:7"; one that came later: "addon:late:…"); the video's own tracks have none of these */
    fun sourceOf(id: String?) = when {
        id == null -> IN_FILE
        id.contains("copy:") -> FROM_OTHER_COPY
        id.contains("stream:") -> WITH_STREAM
        id.contains("addon:") -> FROM_ADDON
        else -> IN_FILE
    }

    /** Where a subtitle that came after the player opened is from (its "source": "stream", "copy" or an addon's) */
    fun lateSource(source: String) = when (source) {
        "stream" -> WITH_STREAM
        "copy" -> FROM_OTHER_COPY
        else -> FROM_ADDON
    }

    /** The id PlayerActivity gives a subtitle that came later, once it's added to the video */
    fun lateId(sub: LateSubtitle) = "${sub.source}:late:${sub.url.hashCode()}"

    /** A subtitle that came later and is in the video already (listed with the video's tracks, not again) */
    fun alreadyAttached(sub: LateSubtitle, attachedIds: Set<String>): Boolean {
        val sid = lateId(sub)
        return attachedIds.any { it == sid || it.endsWith(":$sid") }
    }

    /** The languages with two three-letter codes: Stremio's settings use the first ("fre"), files often the other */
    private val TWO_CODES = mapOf(
        "alb" to "sqi", "arm" to "hye", "baq" to "eus", "bur" to "mya", "chi" to "zho", "cze" to "ces", "dut" to "nld",
        "fre" to "fra", "geo" to "kat", "ger" to "deu", "gre" to "ell", "ice" to "isl", "mac" to "mkd", "may" to "msa",
        "per" to "fas", "rum" to "ron", "slo" to "slk", "tib" to "bod", "wel" to "cym",
        "cmn" to "zho", "arb" to "ara", "pob" to "por", // (Mandarin, standard Arabic; OpenSubtitles' own code for Brazilian Portuguese)
        "scc" to "srp", "scr" to "hrv", "nob" to "nor", "nno" to "nor", // (Norwegian's two written forms are one language here)
    )

    /** Tags Media3 files under a wider language (Util.normalizeLanguageCode: "hr" comes back as "hbs-hrv") */
    private val PLAYER_CODES = mapOf("hbs-hrv" to "hrv", "hbs-srp" to "srp", "hbs-bos" to "bos", "ms-ind" to "ind", "ak-twi" to "twi")

    /** The language itself behind one of those tags, with or without a region; null for any other tag */
    fun playerCode(tag: String): String? =
        PLAYER_CODES[tag.lowercase(java.util.Locale.ROOT).split('-', '_').take(2).joinToString("-")]

    /** One three-letter code per language ("fr", "fre" and "fra" are all "fra") */
    fun iso3(lang: String): String {
        playerCode(lang)?.let { return it }
        val code = try { java.util.Locale.forLanguageTag(lang).isO3Language } catch (_: java.util.MissingResourceException) { lang }
            .lowercase(java.util.Locale.ROOT)
        return TWO_CODES[code] ?: code
    }

    fun sameLanguage(a: String?, b: String?): Boolean {
        if (a.isNullOrEmpty() || b.isNullOrEmpty()) return false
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
    private val DUB_CAPTION_LABEL = Regex("""\b(sdh|cc|closed\s+captions?|hearing[\s-]+impaired|dub(title|titles|bed)?)\b""", RegexOption.IGNORE_CASE)

    /** A signs-only subtitle (signs, songs and foreign lines, not the dialogue): marked forced, or named so
     *  ("Signs & Songs", "English (Forced)", "S&S") without also saying it is full ("Full + Songs",
     *  "Signs & Dialogue") */
    fun isSigns(c: VeraSubtitleInfo): Boolean {
        if (c.forced) return true
        val label = c.label.orEmpty()
        return SIGNS_LABEL.containsMatchIn(label) && !FULL_LABEL.containsMatchIn(label)
    }

    /** An explicit dub, closed-caption, SDH or hearing-impaired full subtitle (never a signs-only track). */
    fun isDubCaption(c: VeraSubtitleInfo): Boolean =
        !isSigns(c) && (c.caption || DUB_CAPTION_LABEL.containsMatchIn(c.label.orEmpty()))

    /** The spoken language when the playing audio is a dub (`audio != original`, or Borrow Audio is active);
     *  null when playing the title's original language or when the languages aren't known (`LanguageMenuSpec.lean`). */
    fun dubLanguage(audioLang: String?, originalLanguage: String?, borrowed: Boolean = false): String? {
        val audio = VeraSubtitleStart.spoken(audioLang)
        if (audio.isEmpty()) return null
        if (borrowed) return audio
        val orig = VeraSubtitleStart.spoken(originalLanguage)
        return audio.takeIf { orig.isNotEmpty() && audio != orig }
    }

    /** Distance rank among full subtitles (`LanguageMenuSpec.lean`'s `subFar`):
     *  - On a dub in the same language: borrowed copy (caption then plain) < explicit dub/CC/SDH (file -> stream -> addon) < regular (file -> stream -> addon).
     *  - Otherwise: regular before CC/SDH within each source, closer source first. */
    fun subtitleFar(c: VeraSubtitleInfo, dub: Boolean): Int {
        val caption = isDubCaption(c)
        return if (dub) {
            when {
                c.borrowed -> if (caption) 0 else 1
                caption -> 2 + c.source
                else -> 6 + c.source
            }
        } else {
            if (c.borrowed) 8 else 2 * c.source + if (caption) 1 else 0
        }
    }

    /** The subtitle most likely in sync (PhoneControls.bestSubtitleChoice's order): the language [wanted], else
     *  [second]; not a signs-only one; with [automatic] (no press) one the player has already (a subtitle that
     *  came later is added by rebuilding the video: [isLate]); the file's own before the stream's before addons' */
    fun <T : VeraSubtitleInfo> best(
        all: List<T>,
        wanted: String?,
        second: String?,
        automatic: Boolean,
        dubLanguage: String? = null,
        isLate: (T) -> Boolean,
    ): T? {
        val dubKey = VeraSubtitleStart.spoken(dubLanguage)
        return all.sortedWith(compareBy<T>(
            { if (wanted != null && sameLanguage(it.lang, wanted)) 0 else if (second != null && sameLanguage(it.lang, second)) 1 else 2 },
            { if (isSigns(it)) 1 else 0 },
            { if (automatic && isLate(it)) 1 else 0 },
            { subtitleFar(it, dubKey.isNotEmpty() && inLanguage(it, dubKey)) },
        )).firstOrNull()
    }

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
