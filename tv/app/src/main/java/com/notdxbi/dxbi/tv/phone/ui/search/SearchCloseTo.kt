package com.notdxbi.dxbi.tv.phone.ui.search

import com.notdxbi.dxbi.tv.phone.Title
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import org.json.JSONObject
import java.text.Normalizer

/**
 * "Close to “x”" under "Nothing called “x”." (main quest phase 2, frame 4b): the catalog's titles spelled near what was
 * typed. Addon search and the catalog's own text search match whole words, so a slip ("duen", "oppenhimer") finds
 * nothing there. [find] asks the catalog's title index for each long word's likely slips (a swapped pair, a wrong or
 * missing vowel, a missing h or double letter, one letter too many) as any-of words, takes the indexed word nearest
 * the typed one as its spelling ("dune"), and asks again with the words fixed. Only names a few letters off are kept
 * ([pick]), so the section hides rather than show something unrelated. `SearchCloseToTest` checks it.
 */
internal object SearchCloseTo {
    /** At most this many rows */
    const val MAX = 3

    /** A name this alike (1 = the same) is close: "duen" is one swap from "dune", .75 alike */
    const val MIN_LIKENESS = .72

    /** Rows less alike than the closest one by more than this are left out */
    const val NEAR_BEST = .15

    /** Words this long or longer get their slips asked for; at most [MAX_WORDS] of them, the longest */
    const val MIN_WORD = 4
    const val MAX_WORDS = 2

    /** At most this many slips of one word, asked [PER_ASK] at a time (the catalog reads 8 words of a query) */
    const val MAX_VARIANTS = 64
    const val PER_ASK = 8

    private const val VOWELS = "aeiou"
    private val ARTICLES = listOf("the ", "a ", "an ")

    fun norm(s: String): String =
        Normalizer.normalize(s, Normalizer.Form.NFKD)
            .replace(Regex("\\p{M}+"), "")
            .lowercase()
            .replace(Regex("[^\\p{L}\\p{Nd}\\p{Nl}\\p{No}]+"), " ")
            .trim()

    /** Optimal string alignment distance: insertions, deletions, changes and one swap of neighbours each cost 1 */
    fun distance(a: String, b: String): Int {
        if (a == b) return 0
        if (a.isEmpty()) return b.length
        if (b.isEmpty()) return a.length
        val d = Array(a.length + 1) { IntArray(b.length + 1) }
        for (i in 0..a.length) d[i][0] = i
        for (j in 0..b.length) d[0][j] = j
        for (i in 1..a.length) for (j in 1..b.length) {
            val cost = if (a[i - 1] == b[j - 1]) 0 else 1
            var v = minOf(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
            if (i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1]) v = minOf(v, d[i - 2][j - 2] + 1)
            d[i][j] = v
        }
        return d[a.length][b.length]
    }

    /**
     * How alike [query] and [name] are, 0 to 1: the whole name, or its start as long as the query (a series' subtitle),
     * with or without a leading "The" the query left out ("mandalorain", The Mandalorian)
     */
    fun likeness(query: String, name: String): Double {
        val q = norm(query)
        val n = norm(name)
        if (q.isEmpty() || n.isEmpty()) return 0.0
        fun of(x: String) = 1.0 - distance(q, x).toDouble() / maxOf(q.length, x.length)
        val names = listOf(n) + ARTICLES.filter { n.startsWith(it) && !q.startsWith(it) }.map { n.removePrefix(it) }
        return names.maxOf { m ->
            // (as many of the name's words as the query has)
            val start = m.split(' ').take(q.split(' ').size).joinToString(" ")
            maxOf(of(m), of(start))
        }
    }

    /** A typed [word]'s likely slips, most likely kinds first, [MAX_VARIANTS] at most */
    fun variants(word: String): List<String> {
        val w = word
        val out = LinkedHashSet<String>()
        // (a swapped pair)
        for (i in 0 until w.length - 1) out += w.substring(0, i) + w[i + 1] + w[i] + w.substring(i + 2)
        // (a wrong vowel)
        for (i in w.indices) if (w[i] in VOWELS) for (v in VOWELS) if (v != w[i]) out += w.substring(0, i) + v + w.substring(i + 1)
        // (a missing vowel)
        for (i in 1..w.length) for (v in VOWELS) out += w.substring(0, i) + v + w.substring(i)
        // (a missing h)
        for (i in 1 until w.length) if (w[i - 1] !in VOWELS) out += w.substring(0, i) + "h" + w.substring(i)
        // (one letter too many)
        for (i in w.indices) out += w.removeRange(i, i + 1)
        // (a missing double letter)
        for (i in 1 until w.length) if (w[i] !in VOWELS && w[i] != w[i - 1]) out += w.substring(0, i + 1) + w.substring(i)
        return out.filter { it != w && it.length >= 3 }.take(MAX_VARIANTS)
    }

    /**
     * The indexed word nearest typed [word] (a letter off per four, at least one), fewest length change then most seen
     * first; null when [seen] has the word itself (it's spelled right) or nothing near
     */
    fun correction(word: String, seen: Map<String, Int>): String? {
        if (word in seen) return null
        val room = maxOf(1, word.length / 4)
        return seen.entries.asSequence()
            .filter { it.key.length >= 3 }
            .map { Triple(it.key, distance(word, it.key), it.value) }
            .filter { it.second <= room }
            .minWithOrNull(compareBy<Triple<String, Int, Int>> { it.second }.thenBy { kotlin.math.abs(it.first.length - word.length) }.thenByDescending { it.third })
            ?.first
    }

    /** Close-to rows for [query]: [fetch] is the catalog's text search (its rows, nothing when it fails) */
    suspend fun find(query: String, fetch: suspend (String) -> List<JSONObject>): List<Title> = coroutineScope {
        val q = norm(query)
        if (q.length < 2) return@coroutineScope emptyList()
        val words = q.split(' ').filter { it.isNotEmpty() }
        val varied = words.filter { it.length >= MIN_WORD }.sortedByDescending { it.length }.take(MAX_WORDS).toSet()
        val asks = listOf(query.trim()) + varied.flatMap { w -> variants(w).chunked(PER_ASK).map { it.joinToString(" ") } }
        val first = asks.map { async { fetch(it) } }.awaitAll().flatten()
        val seen = HashMap<String, Int>()
        for (o in first) for (t in listOf(o.optString("title"), o.optString("origTitle"))) {
            if (t.isBlank() || t == "null") continue
            norm(t).split(' ').filter { it.isNotEmpty() }.forEach { seen[it] = (seen[it] ?: 0) + 1 }
        }
        val fixed = words.joinToString(" ") { w -> if (w in varied) correction(w, seen) ?: w else w }
        val more = if (fixed != q) fetch(fixed) else emptyList()
        // (with a spelling found, the titles that have it; the others only if none does)
        val fixedWords = fixed.split(' ')
        val spelled = more.filter { o -> norm(o.optString("title")).split(' ').containsAll(fixedWords) }
        pick(query, spelled).ifEmpty { pick(query, more + first) }
    }

    /**
     * The rows to show: catalog [items] whose title (or original title) is close to [query] and isn't the query
     * itself (that one the addons would have found), most alike first, then the catalog's order; [MAX] at most, and
     * none more than [NEAR_BEST] less alike than the first.
     */
    fun pick(query: String, items: List<JSONObject>): List<Title> {
        val q = norm(query)
        if (q.length < 2) return emptyList()
        return items.asSequence()
            .mapIndexedNotNull { i, o ->
                val name = o.optString("title").trim()
                // (IMDb ids only: More Info opens those)
                if (name.isEmpty() || !o.optString("id").startsWith("tt")) return@mapIndexedNotNull null
                val alike = maxOf(likeness(q, name), o.optString("origTitle").takeIf { it.isNotBlank() && it != "null" }?.let { likeness(q, it) } ?: 0.0)
                if (alike < MIN_LIKENESS || norm(name) == q) null else Triple(i, alike, o)
            }
            .sortedWith(compareByDescending<Triple<Int, Double, JSONObject>> { it.second }.thenBy { it.first })
            .toList()
            .let { rows -> rows.takeWhile { it.second >= rows.first().second - NEAR_BEST } }
            .map { it.third.toTitle() }
            .distinctBy { it.type + ":" + it.id }
            .take(MAX)
    }

    private fun JSONObject.toTitle(): Title {
        val poster = optString("posterPath").takeIf { it.startsWith("/") }?.let { "https://image.tmdb.org/t/p/w185$it" }
        val year = optInt("year", 0).takeIf { it > 0 }?.toString()
        return Title(id = optString("id"), type = if (optString("type") == "series") "series" else "movie", name = optString("title").trim(), poster = poster, year = year)
    }
}
