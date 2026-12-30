package com.notdxbi.dxbi.tv.phone.net

import org.json.JSONObject

/**
 * Pure collection assembly, ordering, viewer-filtering, TVDB franchise selection, More Like This
 * exclusion, and upcoming release subtitle formatting.
 *
 * Implements `vera/proofs/CollectionSpec.lean` 1:1 alongside `vera/reco/more-like.js`.
 */
object VeraCollectionRules {
    const val COLLECTION_MAX_ITEMS = 24
    const val COLLECTION_RAW_MAX_ITEMS = 40
    const val TVDB_LIST_MAX_ENTITIES = 40
    const val TVDB_LIST_CANDIDATES_MAX = 8

    fun localTodayIso(nowMs: Long = System.currentTimeMillis()): String =
        java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).format(java.util.Date(nowMs))

    data class CollectionEntryInput(
        val id: String,
        val type: String,
        val name: String,
        val year: String? = null,
        val releaseDate: String? = null,
        val poster: String? = null,
    )

    data class CollectionItemRaw(
        val id: String,
        val type: String,
        val name: String,
        val year: String?,
        val releaseDate: String?,
        val poster: String?,
        val current: Boolean,
        val upcoming: Boolean,
    )

    data class CollectionRaw(
        val name: String,
        val items: List<CollectionItemRaw>,
        val extraPinnedKeys: Set<String> = emptySet(),
    )

    data class TvdbEntityRef(
        val seriesId: Int,
        val movieId: Int,
        val order: Int,
    )

    data class TvdbListCandidate(
        val id: Int,
        val name: String,
        val isOfficial: Boolean,
        val tags: List<String>,
        val entities: List<TvdbEntityRef>,
    ) {
        val entityCount: Int get() = entities.size
    }

    data class Subtitle(val text: String?, val upcoming: Boolean)

    private val DATE_FULL_RE = Regex("^\\d{4}-\\d{2}-\\d{2}")
    private val DATE_YM_RE = Regex("^\\d{4}-\\d{2}$")
    private val DATE_Y_RE = Regex("^\\d{4}$")
    private val TVDB_EDITORIAL_RE = Regex(
        "\\b(thetvdb|awards?|emmys?|oscars?|academy\\s+awards?|golden\\s+globes?|bafta|critics|(?:best|worst|greatest)\\s+(?:of|shows?|series|movies?|films?|tv|episodes?)|top\\s+\\d+|winners?|nominees?|nominated|originals?|favorites?|favourites?|watchlist|must[\\s-]?watch|trending|popular|featured|recommended|coming\\s+soon|new\\s+releases?|classics?|hall\\s+of\\s+fame|staff\\s+picks?|editor'?s?\\s+picks?|century|decade|\\d{4}\\s+in\\s+(tv|film|television|movies)|box\\s+office|highest[\\s-]?grossing|streaming\\s+on|studios)\\b",
        RegexOption.IGNORE_CASE,
    )
    private val NON_ALNUM_RE = Regex("[^a-z0-9]+")
    private val LEADING_THE_RE = Regex("^the\\s+")
    private val TVDB_EDITORIAL_TAG_RE = Regex(
        "\\b(award|emmy|oscar|editorial|network|studios?|year|decade)\\b",
        RegexOption.IGNORE_CASE,
    )
    private val COLLECTION_SUFFIX_RE = Regex("(?:\\s+(?:franchise|collection|universe|trilogy|saga|series))+$")

    private val WEEKDAYS = arrayOf("Thursday", "Friday", "Saturday", "Sunday", "Monday", "Tuesday", "Wednesday")
    private val MONTHS = arrayOf("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")

    fun normalizeReleaseDate(raw: String?): String? {
        val s = raw?.trim().orEmpty()
        return when {
            DATE_FULL_RE.containsMatchIn(s) -> s.substring(0, 10)
            DATE_YM_RE.matches(s) -> s
            DATE_Y_RE.matches(s) -> s
            else -> null
        }
    }

    fun parseDateNum(raw: String?): Int? {
        val s = normalizeReleaseDate(raw) ?: return null
        return when (s.length) {
            10 -> s.replace("-", "").toIntOrNull()
            7 -> s.replace("-", "").toIntOrNull()?.let { it * 100 + 99 }
            4 -> s.toIntOrNull()?.let { it * 10000 + 9999 }
            else -> null
        }
    }

    fun isTvdbEditorialList(name: String?, tags: List<String> = emptyList()): Boolean {
        val clean = name?.trim().orEmpty()
        if (clean.isEmpty()) return true
        if (TVDB_EDITORIAL_RE.containsMatchIn(clean)) return true
        return tags.any { TVDB_EDITORIAL_TAG_RE.containsMatchIn(it) }
    }

    private val FRANCHISE_WORD_RE = Regex("\\b(franchise|universe|collection)\\b")
    private val FRANCHISE_STOP_WORDS = setOf("the", "of", "and", "in", "for", "with", "series", "show", "shows", "movies", "films")

    fun tvdbNamedFranchiseTier(
        listName: String?,
        isOfficial: Boolean,
        tags: List<String>,
        currentTitle: String?,
    ): Int {
        if (isOfficial || isTvdbEditorialList(listName, tags)) return 0
        fun norm(s: String?): String = LEADING_THE_RE.replace(
            NON_ALNUM_RE.replace((s ?: "").lowercase(java.util.Locale.US), " ").trim(),
            "",
        )
        val rawTitle = currentTitle?.trim().orEmpty()
        val bases = buildList {
            val full = norm(rawTitle)
            if (full.length >= 4) add(full)
            val colon = rawTitle.indexOf(':')
            if (colon > 0) {
                val pref = norm(rawTitle.substring(0, colon))
                if (pref.length >= 4 && pref !in this) add(pref)
            }
        }
        if (bases.isEmpty()) return 0
        val ln = norm(listName)
        if (bases.any { b -> ln == "$b franchise" || ln == "$b universe" || ln == "$b collection" }) return 2
        if (FRANCHISE_WORD_RE.containsMatchIn(ln)) {
            val strippedStr = FRANCHISE_WORD_RE.replace(ln, " ").replace(Regex("\\s+"), " ").trim()
            if (strippedStr.length >= 6 && strippedStr.contains(' ') && bases.any { b -> b.startsWith("$strippedStr ") }) return 2
            fun sigWords(s: String): List<String> = s.split(' ').filter { it.length >= 3 && it !in FRANCHISE_STOP_WORDS }
            val stripped = sigWords(strippedStr)
            if (stripped.size >= 2) {
                for (b in bases) {
                    val bSet = sigWords(b).toHashSet()
                    if (stripped.all { it in bSet }) return 2
                }
            }
        }
        if (bases.any { b -> ln == b }) return 1
        if (ln.length >= 6 && ln.contains(' ') && bases.any { b -> b.startsWith("$ln ") }) return 1
        return 0
    }

    fun isTvdbNamedFranchiseFallback(
        listName: String?,
        isOfficial: Boolean,
        tags: List<String>,
        currentTitle: String?,
    ): Boolean = tvdbNamedFranchiseTier(listName, isOfficial, tags, currentTitle) > 0

    fun pickTightestTvdbList(lists: List<TvdbListCandidate>): TvdbListCandidate? {
        var best: TvdbListCandidate? = null
        for (l in lists) {
            if (!l.isOfficial || isTvdbEditorialList(l.name, l.tags)) continue
            if (l.entityCount !in 2..TVDB_LIST_MAX_ENTITIES) continue
            if (best == null || l.entityCount < best.entityCount || (l.entityCount == best.entityCount && l.id < best.id)) {
                best = l
            }
        }
        return best
    }

    /** 1:1 with `Vera.Collection.pickTvdbList` (`CollectionSpec.lean`): official first, else tight named-franchise fallback. */
    fun pickTvdbList(lists: List<TvdbListCandidate>, currentTitle: String? = null): TvdbListCandidate? {
        pickTightestTvdbList(lists)?.let { return it }
        for (wantTier in intArrayOf(2, 1)) {
            var best: TvdbListCandidate? = null
            for (l in lists) {
                if (tvdbNamedFranchiseTier(l.name, l.isOfficial, l.tags, currentTitle) != wantTier) continue
                if (l.entityCount !in 2..COLLECTION_MAX_ITEMS) continue
                if (best == null || l.entityCount < best.entityCount || (l.entityCount == best.entityCount && l.id < best.id)) {
                    best = l
                }
            }
            if (best != null) return best
        }
        return null
    }

    /** 1:1 with `Vera.Collection.preferDate` (`CollectionSpec.lean`): never downgrades an exact TMDB date to a coarser TVDB year. */
    fun preferMorePreciseDate(tmdbDate: String?, tvdbDate: String?): String? {
        val t = normalizeReleaseDate(tmdbDate)
        val v = normalizeReleaseDate(tvdbDate)
        return when {
            t != null && v != null -> if (t.length >= v.length) t else v
            t != null -> t
            else -> v
        }
    }

    /** 1:1 with `Vera.Collection.selectWindow` (`CollectionSpec.lean`). */
    fun <T> selectWindow(
        maxItems: Int,
        sorted: List<T>,
        isCurrent: (T) -> Boolean,
        isUpcoming: (T) -> Boolean,
        isExtraPinned: (T) -> Boolean = { false },
    ): List<T> {
        if (sorted.size <= maxItems) return sorted
        val isPinned = { x: T -> isCurrent(x) || isUpcoming(x) || isExtraPinned(x) }
        val pinned = sorted.filter(isPinned)
        val curIdx = sorted.indexOfFirst(isCurrent).let { if (it >= 0) it else sorted.lastIndex }
        if (pinned.size >= maxItems) {
            val cur = pinned.filter(isCurrent)
            val ups = pinned.filter { !isCurrent(it) && isUpcoming(it) }
            val keepUps = ups.take((maxItems - cur.size).coerceAtLeast(0)).toSet()
            val extraBudget = (maxItems - cur.size - keepUps.size).coerceAtLeast(0)
            val extraIdxs = sorted.indices
                .filter { !isCurrent(sorted[it]) && !isUpcoming(sorted[it]) && isExtraPinned(sorted[it]) }
                .sortedWith(compareBy<Int> { kotlin.math.abs(it - curIdx) }.thenBy { it })
                .take(extraBudget)
                .toHashSet()
            return sorted.filterIndexed { idx, x -> isCurrent(x) || x in keepUps || idx in extraIdxs }
        }
        val budget = maxItems - pinned.size
        val unpinnedIdxs = sorted.indices.filter { !isPinned(sorted[it]) }
            .sortedWith(compareBy<Int> { kotlin.math.abs(it - curIdx) }.thenBy { it })
        val keepIdxs = unpinnedIdxs.take(budget).toHashSet()
        return sorted.filterIndexed { idx, x -> isPinned(x) || idx in keepIdxs }
    }

    fun buildCollection(
        name: String?,
        currentType: String,
        currentId: String,
        todayIso: String,
        rawEntries: List<CollectionEntryInput>,
        maxItems: Int = COLLECTION_MAX_ITEMS,
        isExtraPinned: (CollectionItemRaw) -> Boolean = { false },
        requireCurrent: Boolean = false,
    ): CollectionRaw? {
        val cleanName = name?.trim().orEmpty()
        if (cleanName.isEmpty()) return null
        val seen = HashSet<String>()
        val items = ArrayList<CollectionItemRaw>(rawEntries.size)
        for (e in rawEntries) {
            val id = e.id.trim()
            val type = when (e.type) {
                "movie" -> "movie"
                "series" -> "series"
                else -> continue
            }
            if (!IMDB_ID_RE.matches(id)) continue
            val key = "$type:$id"
            if (!seen.add(key)) continue
            val releaseDate = normalizeReleaseDate(e.releaseDate)
            val year = e.year?.trim()?.take(4)?.takeIf { DATE_Y_RE.matches(it) }
                ?: releaseDate?.take(4)
            val poster = e.poster?.trim()?.takeIf { it.startsWith("https://") }
            val upcoming = releaseDate != null && releaseDate.length == 10 && releaseDate > todayIso
            items.add(
                CollectionItemRaw(
                    id = id,
                    type = type,
                    name = e.name,
                    year = year,
                    releaseDate = releaseDate,
                    poster = poster,
                    current = type == currentType && id == currentId,
                    upcoming = upcoming,
                ),
            )
        }
        items.sortWith(
            Comparator { a, b ->
                val da = parseDateNum(a.releaseDate)
                val db = parseDateNum(b.releaseDate)
                when {
                    da != null && db != null -> if (da != db) da.compareTo(db) else a.id.compareTo(b.id)
                    da != null -> -1
                    db != null -> 1
                    else -> a.id.compareTo(b.id)
                }
            },
        )
        val windowed = selectWindow(maxItems, items, { it.current }, { it.upcoming }, isExtraPinned)
        if (windowed.size < 2) return null
        if (requireCurrent && windowed.none { it.current }) return null
        val pinnedKeys = if (maxItems > COLLECTION_MAX_ITEMS) {
            windowed.filter(isExtraPinned).mapTo(HashSet()) { "${it.type}:${it.id}" }
        } else {
            emptySet()
        }
        return CollectionRaw(name = cleanName, items = windowed, extraPinnedKeys = pinnedKeys)
    }

    /** Normalizes a collection/franchise heading to its comparable base name (empty if < 4 chars). */
    fun collectionBaseName(name: String?): String {
        val norm = LEADING_THE_RE.replace(
            NON_ALNUM_RE.replace((name ?: "").lowercase(java.util.Locale.US), " ").trim(),
            "",
        )
        val base = COLLECTION_SUFFIX_RE.replace(norm, "").trim()
        return if (base.length >= 4) base else ""
    }

    private val COLLECTION_SUFFIX_CI_RE = Regex("(?:\\s+(?:franchise|collection|universe|trilogy|saga|series))+$", RegexOption.IGNORE_CASE)
    private val NON_NARRATIVE_GENRES = setOf(99, 10763, 10764, 10767)

    fun stripCollectionSuffix(name: String?): String =
        COLLECTION_SUFFIX_CI_RE.replace(name?.trim().orEmpty(), "").trim()

    /** 1:1 with `Vera.Collection.pickAnchorSeries` (`CollectionSpec.lean`): earliest series item in chronological order. */
    fun pickAnchorSeries(col: CollectionRaw?): CollectionItemRaw? =
        col?.items?.firstOrNull { it.type == "series" }

    /**
     * 1:1 with `Vera.Collection.adoptAnchorTvdbCollection` (`CollectionSpec.lean`):
     * upgrades a standalone same-creator series cluster to the anchor's canonical TVDB franchise when
     * the anchor's TVDB list contains `anchorId`, preserving the canonical franchise name and unioning
     * the current series + discovered siblings.
     */
    fun adoptAnchorTvdbCollection(
        anchorCol: CollectionRaw?,
        anchorId: String,
        fallbackName: String,
        currentEntry: CollectionEntryInput,
        extras: List<CollectionEntryInput>,
        currentId: String,
        todayIso: String,
        maxItems: Int = COLLECTION_MAX_ITEMS,
    ): CollectionRaw? {
        val standalone = buildCollection(
            name = fallbackName,
            currentType = "series",
            currentId = currentId,
            todayIso = todayIso,
            rawEntries = listOf(currentEntry) + extras,
            maxItems = maxItems,
        )
        if (anchorCol == null) return standalone
        val hasAnchor = anchorCol.items.any { it.type == "series" && it.id == anchorId }
        if (!hasAnchor) return standalone
        val anchorEntries = anchorCol.items.map {
            CollectionEntryInput(
                id = it.id,
                type = it.type,
                name = it.name,
                year = it.year,
                releaseDate = it.releaseDate,
                poster = it.poster,
            )
        }
        return buildCollection(
            name = anchorCol.name,
            currentType = "series",
            currentId = currentId,
            todayIso = todayIso,
            rawEntries = anchorEntries + currentEntry + extras,
            maxItems = maxItems,
        ) ?: standalone
    }

    /**
     * 1:1 with `Vera.Collection.seriesCreditEligible` (`CollectionSpec.lean`):
     * accepts Creator, Writer/EP (>= 2 eps), and same-medium distinct-title Original Series Creator
     * spinoffs, while rejecting Documentary/News/Reality/Talk specials for narrative series.
     */
    fun seriesCreditEligible(
        job: String,
        episodeCount: Double?,
        curGenres: Collection<Int>,
        candGenres: Collection<Int>,
        sameExactTitle: Boolean,
    ): Boolean {
        val curNonNarrative = curGenres.any { it in NON_NARRATIVE_GENRES }
        val candNonNarrative = candGenres.any { it in NON_NARRATIVE_GENRES }
        if (candNonNarrative && !curNonNarrative) return false
        if (job == "Creator") return true
        if ((job == "Executive Producer" || job == "Writer") && (episodeCount == null || episodeCount >= 2.0)) return true
        if (job == "Original Series Creator") {
            val candHasGenres = candGenres.isNotEmpty()
            val curAnimated = 16 in curGenres
            val candAnimated = 16 in candGenres
            return (!candHasGenres || candAnimated == curAnimated) && !sameExactTitle
        }
        return false
    }

    /** 1:1 with `Vera.Collection.stemMatches` (`CollectionSpec.lean`): symmetric exact or multi-word prefix match. */
    fun stemMatches(a: String?, b: String?): Boolean {
        if (a.isNullOrEmpty() || b.isNullOrEmpty()) return false
        if (a == b) return true
        fun isMultiPrefix(pref: String, full: String): Boolean =
            pref.length >= 6 && pref.contains(' ') && full.startsWith("$pref ")
        return isMultiPrefix(a, b) || isMultiPrefix(b, a)
    }

    /**
     * 1:1 with `Vera.Collection.mergeMovieCollections` (`CollectionSpec.lean`):
     * prefers an aligned TVDB official franchise list over TMDB's direct-sequel movie collection
     * (uniting any TMDB-only entries such as upcoming sequels, upgrading overlapping items with
     * TMDB artwork/titles/more-precise dates, and pinning TMDB direct sequels in the 24-item window),
     * keeping TMDB unchanged when TVDB is absent or unaligned.
     */
    fun mergeMovieCollections(
        tmdbCol: CollectionRaw?,
        tvdbOfficialCol: CollectionRaw?,
        currentType: String,
        currentId: String,
        todayIso: String,
        maxItems: Int = COLLECTION_MAX_ITEMS,
    ): CollectionRaw? {
        if (tvdbOfficialCol == null) return tmdbCol
        if (tmdbCol == null) return tvdbOfficialCol
        val tvdbKeys = tvdbOfficialCol.items.mapTo(HashSet()) { "${it.type}:${it.id}" }
        val sharesOther = tmdbCol.items.any { it.id != currentId && "${it.type}:${it.id}" in tvdbKeys }
        val tmdbBase = collectionBaseName(tmdbCol.name)
        val tvdbBase = collectionBaseName(tvdbOfficialCol.name)
        val nameMatches = tmdbBase.isNotEmpty() && tmdbBase == tvdbBase
        if (!sharesOther && !nameMatches) return tmdbCol
        val tmdbByKey = tmdbCol.items.associateBy { "${it.type}:${it.id}" }
        val combined = ArrayList<CollectionEntryInput>(tvdbOfficialCol.items.size + tmdbCol.items.size)
        for (it in tvdbOfficialCol.items) {
            val tm = tmdbByKey["${it.type}:${it.id}"]
            val bestDate = preferMorePreciseDate(tm?.releaseDate, it.releaseDate)
            combined.add(
                CollectionEntryInput(
                    id = it.id,
                    type = it.type,
                    name = tm?.name?.takeIf { n -> n.isNotEmpty() } ?: it.name,
                    year = bestDate?.take(4) ?: tm?.year ?: it.year,
                    releaseDate = bestDate,
                    poster = tm?.poster ?: it.poster,
                ),
            )
        }
        for (tm in tmdbCol.items) {
            if ("${tm.type}:${tm.id}" !in tvdbKeys) {
                combined.add(
                    CollectionEntryInput(
                        id = tm.id,
                        type = tm.type,
                        name = tm.name,
                        year = tm.year,
                        releaseDate = tm.releaseDate,
                        poster = tm.poster,
                    ),
                )
            }
        }
        return buildCollection(
            name = tvdbOfficialCol.name,
            currentType = currentType,
            currentId = currentId,
            todayIso = todayIso,
            rawEntries = combined,
            maxItems = maxItems,
            isExtraPinned = { "${it.type}:${it.id}" in tmdbByKey },
        ) ?: tmdbCol
    }

    /**
     * 1:1 with `Vera.Collection.filterAndWindowCollection` (`CollectionSpec.lean` Theorems 27–28):
     * filters the full cached roster for this viewer FIRST, then applies the 24-item window so
     * kids-safe items outside a pre-filter window are never erased.
     */
    fun filterCollectionForViewer(
        col: CollectionRaw?,
        keptKeys: Set<String>,
        maxItems: Int = COLLECTION_MAX_ITEMS,
    ): CollectionRaw? {
        if (col == null) return null
        val filtered = col.items.filter { "${it.type}:${it.id}" in keptKeys }
        val windowed = selectWindow(
            maxItems = maxItems,
            sorted = filtered,
            isCurrent = { it.current },
            isUpcoming = { it.upcoming },
            isExtraPinned = { "${it.type}:${it.id}" in col.extraPinnedKeys },
        )
        return if (windowed.size < 2) null else CollectionRaw(name = col.name, items = windowed)
    }

    fun previewCollectionWindow(col: CollectionRaw?, maxItems: Int = COLLECTION_MAX_ITEMS): List<CollectionItemRaw> {
        if (col == null) return emptyList()
        return selectWindow(
            maxItems = maxItems,
            sorted = col.items,
            isCurrent = { it.current },
            isUpcoming = { it.upcoming },
            isExtraPinned = { "${it.type}:${it.id}" in col.extraPinnedKeys },
        )
    }

    fun <T> excludeFromMoreLike(
        col: CollectionRaw?,
        currentId: String,
        candidates: List<T>,
        idOf: (T) -> String,
    ): List<T> {
        val blocked = HashSet<String>()
        if (currentId.isNotEmpty()) blocked.add(currentId)
        col?.items?.forEach { blocked.add(it.id) }
        return candidates.filter { idOf(it) !in blocked }
    }

    /** Howard Hinnant's civil-from-days inverse: days since 1970-01-01 (Thu = 0). */
    internal fun daysSinceEpoch(year: Int, month: Int, day: Int): Long {
        val y = (year - if (month <= 2) 1 else 0).toLong()
        val era = (if (y >= 0) y else y - 399) / 400
        val yoe = y - era * 400
        val m = month.toLong()
        val doy = (153 * (m + if (m > 2) -3 else 9) + 2) / 5 + day - 1
        val doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        return era * 146097 + doe - 719468
    }

    private fun parseYmd(iso: String?): Triple<Int, Int, Int>? {
        val s = iso?.trim() ?: return null
        if (s.length < 10 || s[4] != '-' || s[7] != '-') return null
        val y = s.substring(0, 4).toIntOrNull() ?: return null
        val m = s.substring(5, 7).toIntOrNull()?.takeIf { it in 1..12 } ?: return null
        val d = s.substring(8, 10).toIntOrNull()?.takeIf { it in 1..31 } ?: return null
        return Triple(y, m, d)
    }

    /**
     * Formats the subtitle under a collection poster card:
     * - Released: "2021" (upcoming = false)
     * - Upcoming within 6 days: "Releases Tomorrow" / "Releases Tuesday" (upcoming = true)
     * - Upcoming same year: "Releases Dec 18" (upcoming = true)
     * - Upcoming future year: "Releases Dec 18, 2027" or "Releases 2027" (upcoming = true)
     */
    fun formatSubtitle(year: String?, releaseDate: String?, todayIso: String, upcomingHint: Boolean = false): Subtitle {
        val today = parseYmd(todayIso)
        val rel = parseYmd(releaseDate)
        if (today != null && rel != null) {
            val todayDays = daysSinceEpoch(today.first, today.second, today.third)
            val relDays = daysSinceEpoch(rel.first, rel.second, rel.third)
            val diff = relDays - todayDays
            if (diff > 0) {
                val label = when {
                    diff == 1L -> "Releases Tomorrow"
                    diff in 2L..6L -> {
                        val wd = (((relDays % 7) + 7) % 7).toInt()
                        "Releases ${WEEKDAYS[wd]}"
                    }
                    rel.first == today.first -> "Releases ${MONTHS[rel.second - 1]} ${rel.third}"
                    else -> "Releases ${MONTHS[rel.second - 1]} ${rel.third}, ${rel.first}"
                }
                return Subtitle(label, upcoming = true)
            }
            // Full release date has arrived locally: never treat a cached upcomingHint as unreleased
            return Subtitle(rel.first.toString(), upcoming = false)
        }
        val cleanYear = year?.trim()?.take(4)?.takeIf { DATE_Y_RE.matches(it) }
            ?: releaseDate?.trim()?.take(4)?.takeIf { DATE_Y_RE.matches(it) }
        if (upcomingHint || (cleanYear != null && today != null && cleanYear.toInt() > today.first)) {
            return Subtitle(if (cleanYear != null) "Releases $cleanYear" else "Coming soon", upcoming = true)
        }
        return Subtitle(cleanYear, upcoming = false)
    }

    /**
     * Whether a collection entry is safe to surface in Search's "More like…" grid:
     * requires a real release date or 4-digit year (rejecting null, blank, and Android's `"null"` string)
     * and must not be upcoming as of [todayIso].
     */
    fun isReleasedForSearch(year: String?, releaseDate: String?, todayIso: String, upcomingHint: Boolean = false): Boolean {
        val normDate = normalizeReleaseDate(releaseDate)
        val normYear = year?.trim()?.take(4)?.takeIf { DATE_Y_RE.matches(it) }
        if (normDate == null && normYear == null) return false
        return !formatSubtitle(normYear, normDate, todayIso, upcomingHint).upcoming
    }

    /**
     * Builds the ordered row list for Search's "More like…" grid (which has no separate Collection row):
     * mirrors Desktop `desktopLike` — leads with at most 4 chronologically nearest released, dated,
     * non-current collection items, then `like`, then remaining released collection items (up to 20 total),
     * deduplicated by IMDb ID so large franchises never crowd out similar picks.
     */
    fun searchMoreRows(
        more: JSONObject?,
        currentId: String,
        todayIso: String = localTodayIso(),
    ): List<JSONObject> {
        if (more == null) return emptyList()
        val colItems = ArrayList<JSONObject>()
        var curIdx = -1
        more.optJSONObject("collection")?.optJSONArray("items")?.let { arr ->
            for (i in 0 until arr.length()) {
                val item = arr.optJSONObject(i) ?: continue
                colItems.add(item)
                val iid = if (item.isNull("id")) "" else item.optString("id")
                if (curIdx < 0 && (item.optBoolean("current", false) || (currentId.isNotEmpty() && iid == currentId))) {
                    curIdx = colItems.lastIndex
                }
            }
        }
        val anchor = if (curIdx >= 0) curIdx else (colItems.size - 1).coerceAtLeast(0)
        val seenCol = HashSet<String>().apply { if (currentId.isNotEmpty()) add(currentId) }
        val colReleased = ArrayList<Pair<Int, JSONObject>>()
        for (i in colItems.indices) {
            val item = colItems[i]
            val iid = if (item.isNull("id")) "" else item.optString("id")
            val rel = if (item.isNull("releaseDate")) null else item.optString("releaseDate")
            val yr = if (item.isNull("year")) null else item.optString("year")
            if (iid.startsWith("tt") && !item.optBoolean("current", false) &&
                isReleasedForSearch(yr, rel, todayIso, item.optBoolean("upcoming", false)) &&
                seenCol.add(iid)
            ) {
                colReleased.add(i to item)
            }
        }
        val leadIdxs = colReleased
            .sortedWith(compareBy<Pair<Int, JSONObject>> { kotlin.math.abs(it.first - anchor) }.thenBy { it.first })
            .take(4)
            .mapTo(HashSet()) { it.first }
        val lead = ArrayList<JSONObject>(4)
        val tail = ArrayList<JSONObject>()
        for ((idx, item) in colReleased) {
            if (idx in leadIdxs) lead.add(item) else tail.add(item)
        }
        val seen = HashSet<String>().apply { if (currentId.isNotEmpty()) add(currentId) }
        val out = ArrayList<JSONObject>(20)
        fun pushUnique(item: JSONObject) {
            if (out.size >= 20) return
            val iid = if (item.isNull("id")) "" else item.optString("id")
            if (iid.startsWith("tt") && seen.add(iid)) out.add(item)
        }
        lead.forEach(::pushUnique)
        more.optJSONArray("like")?.let { arr ->
            for (i in 0 until arr.length()) {
                val item = arr.optJSONObject(i) ?: continue
                pushUnique(item)
            }
        }
        tail.forEach(::pushUnique)
        return out
    }
}
