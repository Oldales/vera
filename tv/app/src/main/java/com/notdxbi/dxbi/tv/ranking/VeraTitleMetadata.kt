package com.notdxbi.dxbi.tv.ranking

import org.json.JSONObject
import java.text.Normalizer
import java.util.Locale

/**
 * Pure Kotlin title metadata helpers shared across Android mobile and TV:
 * 1. Movie online/digital release extraction, classification, and user-facing badge formatting.
 * 2. Network & studio regional/feed deduplication, canonical winner selection, and series echo suppression.
 *
 * Formally specified and proved in `vera/proofs/TitleMetadataSpec.lean`; mirrors `vera/core/title-metadata.js` 1:1.
 * Keep this file free of Android/Compose imports so it runs cleanly on JVM unit tests for both flavors, and of
 * java.time (minSdk 24, no desugaring): it needs Android 8, and a film's page closed the app on Android 7.
 */
object VeraTitleMetadata {

    const val RECENT_THEATRICAL_DAYS: Long = 90L

    private val ISO_DATE_RE = Regex("""^\d{4}-\d{2}-\d{2}$""")
    private val MONTHS_SHORT = arrayOf("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
    private val MARKS_RE = Regex("\\p{M}+")
    private val APOSTROPHE_NORM_RE = Regex("[’‘`´]")
    private val MULTI_SPACE_RE = Regex("\\s+")

    private val FEED_PAREN_RE = Regex(
        """\s*\((?:us|u\.s\.|usa|uk|u\.k\.|ca|canada|au|australia|nz|new zealand|ie|ireland|asia|southeast asia|sea|europe|emea|cee|latin america|latam|middle east|mena|africa|nordic|scandinavia|benelux|international|global|worldwide|france|germany|spain|italy|japan|korea|india|brazil|mexico|poland|netherlands|sweden|norway|denmark|finland|portugal|turkey|russia|taiwan|hong kong|philippines|israel|arabic|arabia|espana|españa|italia|deutschland|brasil|mexico|méxico|latinoamerica|latinoamérica|francia|east|west|hd|sd|4k|uhd|\+1|\+2|scotland|wales|northern ireland|london|england)\)\s*$""",
        RegexOption.IGNORE_CASE,
    )

    private val FEED_SUFFIX_RE = Regex(
        """(?:(?:\s*[-–—:/]\s*|\s+)(?:east|west|hd|sd|4k|uhd|\+1|\+2|24/7|on demand|vod|uk|u\.k\.|us|u\.s\.|usa|ca|canada|au|australia|nz|new zealand|ie|ireland|southeast asia|asia|sea|europe|emea|cee|latin america|latam|middle east|mena|africa|nordic|scandinavia|benelux|international|global|worldwide|france|germany|spain|italy|japan|korea|india|brazil|mexico|poland|netherlands|sweden|norway|denmark|finland|portugal|turkey|russia|taiwan|hong kong|philippines|israel|arabic|arabia|españa|espana|italia|deutschland|brasil|méxico|latinoamérica|latinoamerica|francia|northern ireland|scotland|wales|london|england))\s*$""",
        RegexOption.IGNORE_CASE,
    )

    private val LEGAL_SUFFIX_RE = Regex(
        """(?:,?\s+(?:inc\.?|incorporated|llc|l\.l\.c\.|ltd\.?|limited|corp\.?|corporation|co\.?|company|gmbh|plc|s\.a\.|s\.r\.l\.|b\.v\.|k\.k\.|a\.g\.|ag|pty\.?))\s*$""",
        RegexOption.IGNORE_CASE,
    )

    private val FAMILY_SUFFIX_RE = Regex(
        """(?:(?:\s*[-–—:/]\s*|\s+)(?:studios?|television|tv|entertainment|productions?|pictures|films?|animation|networks?|originals?|channel|media|group|broadcasting|broadcast|home video|interactive|digital|worldwide|distribution|international))\s*$""",
        RegexOption.IGNORE_CASE,
    )

    // -------------------------------------------------------------------------
    // Section 1: Movie Online / Digital Release Status
    // -------------------------------------------------------------------------

    enum class StreamState {
        PENDING,
        HAS_USABLE,
        CAM_ONLY,
        NO_STREAMS,
    }

    val VERIFIED_DIGITAL_SOURCES: Set<String> = setOf("Remux", "BluRay", "WEB", "HDTV")

    data class StreamSignal(
        val source: String,
        val clip: Boolean = false,
        val pending: Boolean = false,
    )

    /**
     * Classifies an addon stream list into [StreamState] (1:1 with `TitleMetadataSpec.classifyStreamState`).
     * Only verified digital/disc/broadcast sources (`Remux`, `BluRay`, `WEB`, `HDTV`) override TMDB as [StreamState.HAS_USABLE];
     * untagged `"Other"` torrents never suppress an upcoming/in-theaters badge and never falsely trigger [StreamState.CAM_ONLY].
     */
    fun classifyStreamState(items: List<StreamSignal>?, settled: Boolean): StreamState {
        if (items == null) return StreamState.PENDING
        val nonClips = items.filter { !it.clip }
        if (nonClips.any { it.source in VERIFIED_DIGITAL_SOURCES && !it.pending }) return StreamState.HAS_USABLE
        if (!settled) return StreamState.PENDING
        if (nonClips.any { it.source in VERIFIED_DIGITAL_SOURCES }) return StreamState.HAS_USABLE
        if (nonClips.isNotEmpty() && nonClips.all { it.source == "CAM" }) return StreamState.CAM_ONLY
        return StreamState.NO_STREAMS
    }

    enum class ReleaseKind {
        ONLINE,
        CANCELED,
        UPCOMING,
        DIGITAL_SCHEDULED,
        IN_THEATERS,
        CAM_ONLY,
    }

    enum class BadgeTone {
        AMBER,
        NEUTRAL,
    }

    data class ReleaseInfo(
        val status: String? = null,
        val theatricalDate: String? = null,
        val onlineDate: String? = null,
        val theatricalConfirmed: Boolean = false,
    ) {
        fun toJson(): JSONObject = JSONObject()
            .put("status", status ?: JSONObject.NULL)
            .put("theatricalDate", theatricalDate ?: JSONObject.NULL)
            .put("theatricalConfirmed", theatricalConfirmed)
            .put("onlineDate", onlineDate ?: JSONObject.NULL)

        companion object {
            fun fromJson(o: JSONObject?): ReleaseInfo? {
                if (o == null) return null
                fun optClean(k: String): String? = if (o.isNull(k)) null else o.optString(k).trim().takeIf { it.isNotEmpty() }
                val st = optClean("status")
                val td = cleanIsoDate(optClean("theatricalDate"))
                val tc = o.optBoolean("theatricalConfirmed", false)
                val od = cleanIsoDate(optClean("onlineDate"))
                if (st == null && td == null && od == null) return null
                return ReleaseInfo(st, td, od, tc)
            }
        }
    }

    data class ReleaseVerdict(
        val kind: ReleaseKind,
        val date: String? = null,
        val camOnly: Boolean = false,
    )

    data class ReleaseBadge(
        val label: String,
        val detail: String,
        val tone: BadgeTone,
        val kind: ReleaseKind,
    )

    fun todayIsoUtc(nowMs: Long = System.currentTimeMillis()): String = isoFromDays(VeraSeriesMerge.todayEpochDay(nowMs))

    internal fun parseIsoDays(iso: String?): Long? {
        if (iso == null) return null
        val s = iso.trim().take(10)
        if (!ISO_DATE_RE.matches(s)) return null
        return VeraSeriesMerge.dayOf(s)
    }

    internal fun cleanIsoDate(raw: String?): String? {
        if (raw == null) return null
        val s = raw.trim().take(10)
        return if (parseIsoDays(s) != null) s else null
    }

    private fun isoFromDays(days: Long): String = VeraSeriesMerge.isoOfDay(days)

    fun formatShortReleaseDate(iso: String?, todayIso: String = todayIsoUtc()): String {
        val s = cleanIsoDate(iso) ?: return ""
        val y = s.substring(0, 4).toIntOrNull() ?: return ""
        val m = s.substring(5, 7).toIntOrNull() ?: return ""
        val d = s.substring(8, 10).toIntOrNull() ?: return ""
        if (m !in 1..12) return ""
        val ty = todayIso.take(4).toIntOrNull() ?: y
        val mon = MONTHS_SHORT[m - 1]
        return if (y == ty) "$mon $d" else "$mon $d, $y"
    }

    fun formatLongReleaseDate(iso: String?): String {
        val s = cleanIsoDate(iso) ?: return ""
        val y = s.substring(0, 4).toIntOrNull() ?: return ""
        val m = s.substring(5, 7).toIntOrNull() ?: return ""
        val d = s.substring(8, 10).toIntOrNull() ?: return ""
        if (m !in 1..12) return ""
        return "${MONTHS_SHORT[m - 1]} $d, $y"
    }

    /**
     * Extracts structured movie release dates from a TMDB `/movie/{id}?append_to_response=release_dates` payload.
     * Types 2|3 = theatrical; types 4|5|6 = online/home (Digital, Physical, TV); ignores type 1 (festival Premiere).
     */
    fun extractMovieRelease(tmdbInfo: JSONObject?, fallbackReleased: String? = null): ReleaseInfo? {
        val status = tmdbInfo?.let { if (it.isNull("status")) null else it.optString("status").trim().takeIf { s -> s.isNotEmpty() } }
        var theatrical: String? = null
        var theatricalConfirmed = false
        var online: String? = null
        fun takeEarlier(cur: String?, cand: String?): String? =
            if (cand != null && (cur == null || cand < cur)) cand else cur

        val countries = tmdbInfo?.optJSONObject("release_dates")?.optJSONArray("results")
        if (countries != null) {
            for (i in 0 until countries.length()) {
                val c = countries.optJSONObject(i) ?: continue
                val rels = c.optJSONArray("release_dates") ?: continue
                for (j in 0 until rels.length()) {
                    val r = rels.optJSONObject(j) ?: continue
                    val t = r.optInt("type", 0)
                    val dt = cleanIsoDate(if (r.isNull("release_date")) null else r.optString("release_date")) ?: continue
                    if (t == 2 || t == 3) {
                        theatrical = takeEarlier(theatrical, dt)
                        theatricalConfirmed = true
                    } else if (t == 4 || t == 5 || t == 6) {
                        online = takeEarlier(online, dt)
                    }
                }
            }
        }
        val tmdbRel = tmdbInfo?.let { if (it.isNull("release_date")) null else it.optString("release_date") }
        val topRel = cleanIsoDate(tmdbRel) ?: cleanIsoDate(fallbackReleased)
        if (theatrical == null) {
            theatrical = topRel
        } else if (topRel != null) {
            val thDays = parseIsoDays(theatrical)
            val topDays = parseIsoDays(topRel)
            if (thDays != null && topDays != null && thDays - topDays > 1095L) {
                theatrical = topRel
            }
        }
        if (status == null && theatrical == null && online == null) return null
        return ReleaseInfo(status = status, theatricalDate = theatrical, onlineDate = online, theatricalConfirmed = theatricalConfirmed)
    }

    private enum class TmdbStatusKind { RELEASED, UPCOMING_STATUS, CANCELED, UNKNOWN }

    private fun mapTmdbStatus(status: String?): TmdbStatusKind = when (status?.trim()?.lowercase(Locale.ROOT)) {
        "released" -> TmdbStatusKind.RELEASED
        "canceled", "cancelled" -> TmdbStatusKind.CANCELED
        "rumored", "planned", "in production", "post production" -> TmdbStatusKind.UPCOMING_STATUS
        else -> TmdbStatusKind.UNKNOWN
    }

    /** 1:1 with `TitleMetadataSpec.classifyMovieRelease`. */
    fun classifyMovieRelease(
        release: ReleaseInfo?,
        todayIso: String = todayIsoUtc(),
        streamState: StreamState = StreamState.PENDING,
    ): ReleaseVerdict {
        if (streamState == StreamState.HAS_USABLE) {
            return ReleaseVerdict(ReleaseKind.ONLINE)
        }
        val today = parseIsoDays(todayIso) ?: return if (streamState == StreamState.CAM_ONLY) {
            ReleaseVerdict(ReleaseKind.CAM_ONLY, camOnly = true)
        } else {
            ReleaseVerdict(ReleaseKind.ONLINE)
        }
        val status = mapTmdbStatus(release?.status)
        val td = parseIsoDays(release?.theatricalDate)
        val tc = release?.theatricalConfirmed == true
        val od = parseIsoDays(release?.onlineDate)
        val isCam = streamState == StreamState.CAM_ONLY

        if (od != null) {
            if (od <= today) return ReleaseVerdict(ReleaseKind.ONLINE)
            if (status == TmdbStatusKind.CANCELED) return ReleaseVerdict(ReleaseKind.CANCELED)
            if (td != null) {
                if (td > today && !isCam) {
                    return ReleaseVerdict(ReleaseKind.UPCOMING, date = isoFromDays(minOf(td, od)))
                }
                if (today - td <= RECENT_THEATRICAL_DAYS) {
                    return if (tc || isCam) {
                        ReleaseVerdict(ReleaseKind.DIGITAL_SCHEDULED, date = isoFromDays(od), camOnly = isCam)
                    } else {
                        ReleaseVerdict(ReleaseKind.UPCOMING, date = isoFromDays(od))
                    }
                }
                return if (isCam) ReleaseVerdict(ReleaseKind.CAM_ONLY, camOnly = true)
                else ReleaseVerdict(ReleaseKind.ONLINE)
            }
            if (status == TmdbStatusKind.UPCOMING_STATUS && !isCam) {
                return ReleaseVerdict(ReleaseKind.UPCOMING, date = isoFromDays(od))
            }
            return ReleaseVerdict(ReleaseKind.DIGITAL_SCHEDULED, date = isoFromDays(od), camOnly = isCam)
        }

        if (status == TmdbStatusKind.CANCELED) return ReleaseVerdict(ReleaseKind.CANCELED)

        if (td != null) {
            if (td > today) {
                return if (isCam) ReleaseVerdict(ReleaseKind.IN_THEATERS, camOnly = true)
                else ReleaseVerdict(ReleaseKind.UPCOMING, date = isoFromDays(td))
            }
            if (status == TmdbStatusKind.UPCOMING_STATUS) {
                return if (isCam) ReleaseVerdict(ReleaseKind.IN_THEATERS, camOnly = true)
                else ReleaseVerdict(ReleaseKind.UPCOMING)
            }
            if (tc && today - td <= RECENT_THEATRICAL_DAYS) {
                return ReleaseVerdict(ReleaseKind.IN_THEATERS, camOnly = isCam)
            }
            return if (isCam) ReleaseVerdict(ReleaseKind.CAM_ONLY, camOnly = true)
            else ReleaseVerdict(ReleaseKind.ONLINE)
        }

        if (status == TmdbStatusKind.UPCOMING_STATUS) {
            return if (isCam) ReleaseVerdict(ReleaseKind.CAM_ONLY, camOnly = true)
            else ReleaseVerdict(ReleaseKind.UPCOMING)
        }
        return if (isCam) ReleaseVerdict(ReleaseKind.CAM_ONLY, camOnly = true)
        else ReleaseVerdict(ReleaseKind.ONLINE)
    }

    /** What is known of a regular episode for [comingWhen] */
    data class EpisodeFact(val season: Int?, val released: String?, val upcoming: Boolean)

    private val YEAR_RE = Regex("\\d{4}")

    /**
     * A title that isn't out has "Coming Jan 9" where Play is: when it comes, as a day ("2027-01-09"), only a year
     * ("2027") or "" when nobody knows. Null: Play stays, also when nothing says that it isn't out. 1:1 with
     * `comingFilm` and `comingShow` in `TitleMetadataSpec.lean`.
     *
     * [started]: they're in it, have seen it or have it downloaded. [status], [released], [year]: its addon's.
     * [release]: a film's release dates, when they're known.
     */
    fun comingWhen(
        type: String,
        status: String?,
        released: String?,
        year: String?,
        episodes: List<EpisodeFact> = emptyList(),
        release: ReleaseInfo? = null,
        streamState: StreamState = StreamState.PENDING,
        started: Boolean = false,
        todayIso: String = todayIsoUtc(),
    ): String? {
        if (started || streamState == StreamState.HAS_USABLE) return null
        val said = VeraAiringNow.NOT_OUT.contains(status?.trim()?.lowercase(Locale.ROOT)) ||
            mapTmdbStatus(status) == TmdbStatusKind.UPCOMING_STATUS
        val ahead = utcDay(released)?.let { it > todayIso } == true ||
            YEAR_RE.find(year.orEmpty())?.value?.let { it > todayIso.take(4) } == true
        if (type == "movie") {
            if (streamState == StreamState.CAM_ONLY) return null
            val verdict = release?.let { classifyMovieRelease(it, todayIso, streamState) }
                ?: return if (said || ahead) later(released, year, todayIso) else null
            val confirmed = release.theatricalConfirmed || release.onlineDate != null
            return when {
                // (a release on the list, over by now: only the status is behind)
                verdict.kind == ReleaseKind.UPCOMING && confirmed && verdict.date == null -> null
                verdict.kind == ReleaseKind.UPCOMING ->
                    if (confirmed && verdict.date != null) verdict.date else later(verdict.date ?: released, year, todayIso)
                said && !confirmed -> later(released, year, todayIso)
                else -> null
            }
        }
        // (a recap or a trailer among the specials can be out long before the show)
        val regular = episodes.filter { it.season != 0 }.ifEmpty { episodes }
        val days = regular.map { utcDay(it.released) }
        if (days.any { it != null && it <= todayIso }) return null
        val allToCome = regular.isNotEmpty() && regular.indices.all { days[it] != null || regular[it].upcoming }
        if (!said && !allToCome && !ahead) return null
        return days.filterNotNull().minOrNull() ?: later(released, year, todayIso)
    }

    private val OFFSET_RE = Regex("^.{10}[T ](\\d{2}):(\\d{2})(?::\\d{2}(?:[.,]\\d+)?)?([+-])(\\d{2}):?(\\d{2})$")

    /** Its day in UTC, as today is: "2027-01-02T00:05:00+09:00" is January 1st. Null without a date */
    private fun utcDay(raw: String?): String? {
        val day = cleanIsoDate(raw) ?: return null
        val (h, m, sign, oh, om) = OFFSET_RE.find(raw!!.trim())?.destructured ?: return day
        val ahead = (oh.toInt() * 60 + om.toInt()) * if (sign == "-") -1 else 1
        return isoFromDays(parseIsoDays(day)!! + Math.floorDiv(h.toInt() * 60 + m.toInt() - ahead, 1440))
    }

    /** January 1st is what databases write when they only know the year */
    private fun later(released: String?, year: String?, todayIso: String): String {
        val written = cleanIsoDate(released)?.takeIf { utcDay(released)!! > todayIso }
        if (written != null && !written.endsWith("-01-01")) return utcDay(released)!!
        val y = written?.take(4) ?: YEAR_RE.find(year.orEmpty())?.value
        return if (y != null && y >= todayIso.take(4)) y else ""
    }

    /** "Coming Jan 9", "Coming Mar 5, 2028", "Coming 2028" or "Coming soon" */
    fun comingLabel(at: String, todayIso: String = todayIsoUtc()): String =
        "Coming " + formatShortReleaseDate(at, todayIso).ifEmpty { at }.ifEmpty { "soon" }

    fun formatReleaseBadge(verdict: ReleaseVerdict, todayIso: String = todayIsoUtc()): ReleaseBadge? {
        if (verdict.kind == ReleaseKind.ONLINE) return null
        val shortDt = formatShortReleaseDate(verdict.date, todayIso)
        val longDt = formatLongReleaseDate(verdict.date)
        return when (verdict.kind) {
            ReleaseKind.ONLINE -> null
            ReleaseKind.CANCELED -> ReleaseBadge(
                label = "Canceled",
                detail = "This movie was canceled.",
                tone = BadgeTone.NEUTRAL,
                kind = verdict.kind,
            )
            ReleaseKind.UPCOMING -> ReleaseBadge(
                label = if (shortDt.isNotEmpty()) "Coming $shortDt" else "Coming soon",
                detail = if (longDt.isNotEmpty()) "Not released yet — scheduled for $longDt." else "Not released yet.",
                tone = BadgeTone.NEUTRAL,
                kind = verdict.kind,
            )
            ReleaseKind.DIGITAL_SCHEDULED -> ReleaseBadge(
                label = if (verdict.camOnly) {
                    if (shortDt.isNotEmpty()) "Digital $shortDt · CAM only" else "In theaters · CAM only"
                } else {
                    if (shortDt.isNotEmpty()) "In theaters · Digital $shortDt" else "In theaters"
                },
                detail = if (verdict.camOnly) {
                    if (longDt.isNotEmpty()) "No digital release yet (expected $longDt) — only CAM streams are available."
                    else "No digital release yet — only CAM streams are available."
                } else {
                    if (longDt.isNotEmpty()) "Still in theaters — digital release expected $longDt."
                    else "Still in theaters — no digital release yet."
                },
                tone = BadgeTone.AMBER,
                kind = verdict.kind,
            )
            ReleaseKind.IN_THEATERS -> ReleaseBadge(
                label = if (verdict.camOnly) "In theaters · CAM only" else "In theaters · No digital release",
                detail = if (verdict.camOnly) {
                    "Still in theaters — only CAM streams are available right now."
                } else {
                    "Still in theaters — no digital release date announced yet."
                },
                tone = BadgeTone.AMBER,
                kind = verdict.kind,
            )
            ReleaseKind.CAM_ONLY -> ReleaseBadge(
                label = "CAM only · No digital release",
                detail = "Only CAM streams are available right now — no digital release found.",
                tone = BadgeTone.AMBER,
                kind = verdict.kind,
            )
        }
    }

    // -------------------------------------------------------------------------
    // Section 2: Network & Studio Deduplication / Canonicalization
    // -------------------------------------------------------------------------

    data class BrandEntry(
        val id: Int?,
        val kind: String,
        val name: String,
        val logo: String?,
        val country: String?,
    )

    private fun collapseSpace(raw: String?): String {
        if (raw.isNullOrBlank()) return ""
        val norm = Normalizer.normalize(raw, Normalizer.Form.NFD)
            .replace(MARKS_RE, "")
            .lowercase(Locale.ROOT)
            .replace(APOSTROPHE_NORM_RE, "'")
            .replace(MULTI_SPACE_RE, " ")
            .trim()
        return norm
    }

    private fun stripLoop(raw: String?, patterns: List<Regex>): String {
        var cur = collapseSpace(raw)
        repeat(6) {
            var next = cur
            for (re in patterns) {
                val cand = re.replace(next, "").trim()
                if (cand.length >= 2 && cand != next) {
                    next = cand
                    break
                }
            }
            if (next == cur) return cur
            cur = next
        }
        return cur
    }

    private val BASE_PATTERNS = listOf(FEED_PAREN_RE, FEED_SUFFIX_RE)
    private val COMPANY_PATTERNS = listOf(FEED_PAREN_RE, LEGAL_SUFFIX_RE, FEED_SUFFIX_RE)
    private val FAMILY_PATTERNS = listOf(FAMILY_SUFFIX_RE)

    /** Normalized base key for network regional/feed deduplication ("Cartoon Network East" -> "cartoon network"). */
    fun normalizeBrandBase(name: String?): String = stripLoop(name, BASE_PATTERNS)

    /** Normalized base key for production companies (strips regional tags + corporate legal suffixes). */
    fun normalizeCompanyBase(name: String?): String = stripLoop(name, COMPANY_PATTERNS)

    /** Brand family key for suppressing studio echoes on the series Network row ("Cartoon Network Studios" -> "cartoon"). */
    fun brandFamilyKey(name: String?): String {
        var base = stripLoop(name, COMPANY_PATTERNS)
        if (base.endsWith("+") && base.length >= 3) base = base.dropLast(1).trim()
        val fam = stripLoop(base, FAMILY_PATTERNS)
        return if (fam.length >= 2) fam else base
    }

    private fun brandQualityScore(
        name: String,
        id: Int?,
        logo: String?,
        country: String?,
        baseKey: String,
        originSet: Set<String>,
    ): Int {
        val rawNorm = collapseSpace(name)
        val unadorned = if (rawNorm == baseKey) 1 else 0
        val cc = country?.trim()?.uppercase(Locale.ROOT).orEmpty()
        val matchesOrigin = if (cc.isNotEmpty() && cc in originSet) 1 else 0
        val isUS = if (cc == "US") 1 else 0
        val hasLogo = if (!logo.isNullOrBlank()) 1 else 0
        val hasId = if (id != null && id > 0) 1 else 0
        return unadorned * 16 + matchesOrigin * 8 + isUS * 4 + hasLogo * 2 + hasId
    }

    /**
     * Generic canonical brand deduplicator (1:1 with `TitleMetadataSpec.dedupeBrands`).
     * Preserves first-seen slot order and replaces a slot only when a strictly better canonical variant appears.
     */
    fun <T> dedupeBrands(
        items: List<T>,
        originCountries: Collection<String> = emptyList(),
        isCompany: Boolean = false,
        nameOf: (T) -> String,
        idOf: (T) -> Int?,
        logoOf: (T) -> String?,
        countryOf: (T) -> String?,
    ): List<T> {
        if (items.isEmpty()) return emptyList()
        val originSet = originCountries.mapNotNull { it.trim().uppercase(Locale.ROOT).takeIf { s -> s.isNotEmpty() } }.toSet()
        val out = ArrayList<T>(items.size)
        val scores = ArrayList<Int>(items.size)
        val byKey = HashMap<String, Int>(items.size)
        val byId = HashMap<Int, Int>(items.size)
        for (item in items) {
            val nm = nameOf(item).trim()
            if (nm.isEmpty()) continue
            val baseKey = if (isCompany) normalizeCompanyBase(nm) else normalizeBrandBase(nm)
            if (baseKey.isEmpty()) continue
            val id = idOf(item)?.takeIf { it > 0 }
            val score = brandQualityScore(nm, id, logoOf(item), countryOf(item), baseKey, originSet)
            val existingIdx = byKey[baseKey] ?: (if (id != null) byId[id] else null) ?: -1
            if (existingIdx < 0) {
                val slot = out.size
                out.add(item)
                scores.add(score)
                byKey[baseKey] = slot
                if (id != null) byId[id] = slot
            } else if (score > scores[existingIdx]) {
                val prevId = idOf(out[existingIdx])?.takeIf { it > 0 }
                if (prevId != null && prevId != id && byId[prevId] == existingIdx) byId.remove(prevId)
                out[existingIdx] = item
                scores[existingIdx] = score
                byKey[baseKey] = existingIdx
                if (id != null) byId[id] = existingIdx
            }
        }
        return out
    }

    fun dedupeBrandJson(
        items: List<JSONObject>,
        originCountries: Collection<String> = emptyList(),
        isCompany: Boolean = false,
    ): List<JSONObject> = dedupeBrands(
        items = items,
        originCountries = originCountries,
        isCompany = isCompany,
        nameOf = { if (it.isNull("name")) "" else it.optString("name", "") },
        idOf = { if (it.isNull("id")) null else it.optInt("id", 0).takeIf { n -> n > 0 } },
        logoOf = { if (it.isNull("logo")) null else it.optString("logo", "").takeIf { s -> s.isNotBlank() } },
        countryOf = { if (it.isNull("country")) null else it.optString("country", "").takeIf { s -> s.isNotBlank() } },
    )

    /** Selects series Network pills: deduped networks + at most 1 non-echo production company, capped at 4. */
    fun <T> selectSeriesBrandPills(
        networks: List<T>,
        companies: List<T>,
        originCountries: Collection<String> = emptyList(),
        nameOf: (T) -> String,
        idOf: (T) -> Int?,
        logoOf: (T) -> String?,
        countryOf: (T) -> String?,
    ): List<T> {
        val cleanNets = dedupeBrands(networks, originCountries, isCompany = false, nameOf, idOf, logoOf, countryOf)
        val cleanCos = dedupeBrands(companies, originCountries, isCompany = true, nameOf, idOf, logoOf, countryOf)
        val netFamilies = cleanNets.map { brandFamilyKey(nameOf(it)) }.filter { it.isNotEmpty() }.toSet()
        val netBases = cleanNets.map { normalizeBrandBase(nameOf(it)) }.filter { it.isNotEmpty() }.toSet()
        val extra = cleanCos.filter { c ->
            val nm = nameOf(c)
            brandFamilyKey(nm) !in netFamilies && normalizeCompanyBase(nm) !in netBases
        }
        return (cleanNets + extra.take(1)).take(4)
    }
}
