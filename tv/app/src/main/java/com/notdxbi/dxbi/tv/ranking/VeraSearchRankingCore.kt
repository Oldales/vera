package com.notdxbi.dxbi.tv.ranking

import java.text.Normalizer
import java.util.IdentityHashMap
import java.util.Locale
import kotlin.math.abs
import kotlin.math.log10
import org.json.JSONArray
import org.json.JSONObject

/**
 * Pure Kotlin search matching and ranking core shared across Android TV (`Bridge.rankSearch`)
 * and Android mobile (`VeraSearchRanking.kt` adapter + `VeraSearchRankingTest.kt`).
 * Tier monotonicity is formally proved in `vera/proofs/TitleMetadataSpec.lean`.
 * Keep this file free of Android/Compose imports so it runs cleanly on JVM unit tests for both flavors.
 */
data class RankTitle(
    val id: String,
    val type: String,
    val name: String,
    val year: String? = null,
    val genres: List<String> = emptyList(),
)

data class RankRow(
    val key: String,
    val name: String,
    val state: String,
    val items: List<RankTitle>,
    val late: Boolean = false,
)

private val MARKS_RE = Regex("\\p{M}+")
private val APOSTROPHE_RE = Regex("['’‘`´]")
private val NON_WORD_RE = Regex("[^\\p{L}\\p{Nd}\\p{Nl}\\p{No}]+")
private val ADDON_NOTICE_PREFIXES = arrayOf("⚠", "❌", "⛔", "🚫", "❗")

private class DlScratch {
    var prev2 = IntArray(32)
    var prev1 = IntArray(32)
    var curr = IntArray(32)
    fun ensure(size: Int) {
        if (curr.size < size) {
            val next = maxOf(size, curr.size * 2)
            prev2 = IntArray(next)
            prev1 = IntArray(next)
            curr = IntArray(next)
        }
    }
}

private val DL_SCRATCH = ThreadLocal.withInitial { DlScratch() }

/**
 * Folds strictly interior leetspeak digits flanked by letters ("se7en" -> "seven",
 * "m3gan" -> "megan", "fant4stic" -> "fantastic", "deadp00l" -> "deadpool") while leaving
 * trailing/leading numbers ("area51", "oceans11", "apollo13", "fantastic4", "21jumpstreet")
 * and pure numbers ("1917", "2049", "28") untouched.
 */
private fun foldLeetWord(w: String): String {
    val len = w.length
    if (len < 4) return w
    var letters = 0
    var hasDigit = false
    for (i in 0 until len) {
        val c = w[i]
        if (c in 'a'..'z') letters++
        else if (c in '0'..'9') hasDigit = true
    }
    if (letters < 2 || !hasDigit) return w
    var sb: StringBuilder? = null
    var i = 0
    while (i < len) {
        if (w[i] in '0'..'9') {
            val start = i
            while (i < len && w[i] in '0'..'9') i++
            val end = i
            val flanked = start > 0 && end < len && w[start - 1] in 'a'..'z' && w[end] in 'a'..'z'
            var allFoldable = flanked
            if (allFoldable) {
                for (k in start until end) {
                    val d = w[k]
                    if (d != '0' && d != '1' && d != '3' && d != '4' && d != '5' && d != '7') {
                        allFoldable = false
                        break
                    }
                }
            }
            if (allFoldable) {
                val out = sb ?: StringBuilder(len).also { it.append(w, 0, start); sb = it }
                for (k in start until end) {
                    out.append(
                        when (w[k]) {
                            '0' -> 'o'
                            '1' -> 'i'
                            '3' -> 'e'
                            '4' -> 'a'
                            '5' -> 's'
                            '7' -> 'v'
                            else -> w[k]
                        },
                    )
                }
            } else {
                sb?.append(w, start, end)
            }
        } else {
            sb?.append(w[i])
            i++
        }
    }
    return sb?.toString() ?: w
}

/**
 * A name or the typed words as plain words: lower case, accents off ("Pokémon" is "pokemon"), apostrophes gone
 * ("Ocean's" is "oceans"), "&" said as "and", any other sign a space ("Spider-Man" is "spider man")
 */
private fun searchPlainWords(value: String): List<String> {
    val len = value.length
    if (len == 0) return emptyList()
    var ascii = true
    for (i in 0 until len) {
        if (value[i].code >= 0x80) {
            ascii = false
            break
        }
    }
    if (ascii) {
        val out = ArrayList<String>(4)
        val cur = StringBuilder(len)
        for (i in 0 until len) {
            val raw = value[i]
            val c = if (raw in 'A'..'Z') (raw.code + 32).toChar() else raw
            when {
                c in 'a'..'z' || c in '0'..'9' -> cur.append(c)
                c == '\'' || c == '`' -> Unit
                c == '&' -> {
                    if (cur.isNotEmpty()) {
                        out.add(cur.toString())
                        cur.setLength(0)
                    }
                    out.add("and")
                }
                else -> {
                    if (cur.isNotEmpty()) {
                        out.add(cur.toString())
                        cur.setLength(0)
                    }
                }
            }
        }
        if (cur.isNotEmpty()) out.add(cur.toString())
        return out
    }
    return Normalizer.normalize(value.lowercase(Locale.ROOT), Normalizer.Form.NFD)
        .replace(MARKS_RE, "")
        .replace(APOSTROPHE_RE, "")
        .replace("&", " and ")
        .replace(NON_WORD_RE, " ")
        .trim().split(' ').filter { it.isNotEmpty() }
}

internal fun searchWords(value: String) = searchPlainWords(value).joinToString(" ").removePrefix("the ").trim()

/**
 * The words that join two names ("Tanuki to Kitsune" is "Tanuki and Kitsune" in Japanese; "&", "x", "vs"): left out when
 * names are compared, so a title isn't missed for its joining word (REV 53, the owner's "tanuki and kitsune")
 */
private val SEARCH_JOIN = setOf("and", "to", "x", "vs", "et", "und", "y")

/** A name's first word left out when it's one of these ("knight of the seven kingdoms" is "A Knight of the Seven Kingdoms") */
private val SEARCH_ARTICLES = setOf("the", "a", "an")

/** Minor words optionally skipped when testing acronyms ("lotr" -> "Lord of the Rings", "got" -> "Game of Thrones") */
private val ACRONYM_SKIP = setOf("of", "the", "in", "a", "an", "and")

/** Numbers said any way ("Part Two", "Part 2" and "Part II" are one name; not "I", "V" or "X", which are words too) */
// (to twenty: "oceans 11" is "Ocean's Eleven", REV 60)
private val SEARCH_NUMBERS = mapOf(
    "one" to "1", "two" to "2", "three" to "3", "four" to "4", "five" to "5", "six" to "6", "seven" to "7",
    "eight" to "8", "nine" to "9", "ten" to "10", "eleven" to "11", "twelve" to "12", "thirteen" to "13",
    "fourteen" to "14", "fifteen" to "15", "sixteen" to "16", "seventeen" to "17", "eighteen" to "18",
    "nineteen" to "19", "twenty" to "20", "ii" to "2", "iii" to "3", "iv" to "4", "vi" to "6",
    "vii" to "7", "viii" to "8", "ix" to "9", "xi" to "11", "xii" to "12", "xiii" to "13", "xiv" to "14", "xv" to "15",
)

private fun normalizeCoreToken(raw: String): String {
    val leet = foldLeetWord(raw)
    return SEARCH_NUMBERS[leet] ?: leet
}

/** What a name is compared by (REV 54): its plain words, numbers as digits, no first article, no joining words */
// ([joins]: the joining words kept, the name as written: what puts "X-Men" before "Men" for "x-men", REV 59)
private fun searchCore(value: String, joins: Boolean = false): List<String> {
    val words = searchPlainWords(value).map(::normalizeCoreToken)
    val kept = if (words.size > 1 && words[0] in SEARCH_ARTICLES) words.drop(1) else words
    return if (joins) kept else kept.filter { it !in SEARCH_JOIN }
}

private class PreparedText(
    val core: List<String>,
    val coreJoined: String,
    val coreNoSpace: String,
    val coreJoins: List<String>,
    val coreJoinsJoined: String,
    val coreJoinsNoSpace: String,
    val ownWords: List<String>,
    val queryYear: Int? = null,
    val withoutYear: PreparedText? = null,
)

private fun parseQueryYearToken(token: String): Int? {
    if (token.length != 4) return null
    val y = token.toIntOrNull() ?: return null
    return if (y in 1900..2099) y else null
}

private fun buildPreparedFromWords(plain: List<String>, withOwnWords: Boolean, extractYear: Boolean): PreparedText {
    if (plain.isEmpty()) {
        return PreparedText(emptyList(), "", "", emptyList(), "", "", emptyList())
    }
    val mapped = ArrayList<String>(plain.size)
    for (i in plain.indices) mapped.add(normalizeCoreToken(plain[i]))
    val withJoins = if (mapped.size > 1 && mapped[0] in SEARCH_ARTICLES) mapped.subList(1, mapped.size) else mapped
    val withoutJoins = ArrayList<String>(withJoins.size)
    for (i in withJoins.indices) {
        val w = withJoins[i]
        if (w !in SEARCH_JOIN) withoutJoins.add(w)
    }
    val coreJoined = withoutJoins.joinToString(" ")
    val coreNoSpace = withoutJoins.joinToString("")
    val coreJoinsJoined = if (withJoins.size == withoutJoins.size) coreJoined else withJoins.joinToString(" ")
    val coreJoinsNoSpace = if (withJoins.size == withoutJoins.size) coreNoSpace else withJoins.joinToString("")
    val ownWords = if (withOwnWords) {
        val seen = LinkedHashSet<String>()
        for (i in withoutJoins.indices) {
            val w = withoutJoins[i]
            if (w.length >= 3 && w !in SEARCH_PLAIN) seen.add(w)
        }
        if (seen.isEmpty()) emptyList() else ArrayList(seen)
    } else {
        emptyList()
    }
    var queryYear: Int? = null
    var withoutYear: PreparedText? = null
    if (extractYear && plain.size >= 2) {
        // Prefer trailing 4-digit year ("dune 1984", "oldboy 2013"); also allow leading ("1984 dune")
        val trailing = parseQueryYearToken(plain.last())
        val leading = if (trailing == null) parseQueryYearToken(plain.first()) else null
        val y = trailing ?: leading
        if (y != null) {
            val stripped = if (trailing != null) plain.dropLast(1) else plain.drop(1)
            if (stripped.isNotEmpty() && stripped.any { parseQueryYearToken(it) == null }) {
                queryYear = y
                withoutYear = buildPreparedFromWords(stripped, withOwnWords, extractYear = false)
            }
        }
    }
    return PreparedText(withoutJoins, coreJoined, coreNoSpace, withJoins, coreJoinsJoined, coreJoinsNoSpace, ownWords, queryYear, withoutYear)
}

private fun prepareText(value: String, withOwnWords: Boolean = false, extractYear: Boolean = false): PreparedText =
    buildPreparedFromWords(searchPlainWords(value), withOwnWords, extractYear)

/** Lightweight phonetic + double-letter skeleton ("phantom" -> "fantom", "jurassic" -> "jurasic", "schindlers" -> "shindlers"). */
private fun phoneticKey(word: String): String {
    if (word.length < 4) return word
    val s = word
        .replace("sch", "sh")
        .replace("ph", "f")
        .replace("ck", "k")
        .replace("qu", "kw")
    val sb = StringBuilder(s.length)
    var prev = '\u0000'
    for (i in 0 until s.length) {
        val c = s[i]
        if (c != prev) {
            sb.append(c)
            prev = c
        }
    }
    return sb.toString()
}

private fun dlDistanceBounded(a: String, b: String, most: Int): Int {
    val al = a.length
    val bl = b.length
    if (abs(al - bl) > most) return most + 1
    val scratch = DL_SCRATCH.get()!!
    scratch.ensure(bl + 1)
    var prev2 = scratch.prev2
    var prev1 = scratch.prev1
    var curr = scratch.curr
    for (j in 0..bl) prev1[j] = j
    var prev1Min = 0
    for (i in 1..al) {
        curr[0] = i
        var rowMin = i
        val ai = a[i - 1]
        val aiPrev = if (i > 1) a[i - 2] else '\u0000'
        for (j in 1..bl) {
            val bj = b[j - 1]
            val cost = if (ai == bj) 0 else 1
            var v = minOf(prev1[j] + 1, curr[j - 1] + 1, prev1[j - 1] + cost)
            if (i > 1 && j > 1 && ai == b[j - 2] && aiPrev == bj) {
                val t = prev2[j - 2] + 1
                if (t < v) v = t
            }
            curr[j] = v
            if (v < rowMin) rowMin = v
        }
        if (rowMin > most && prev1Min > most) return most + 1
        prev1Min = rowMin
        val tmp = prev2
        prev2 = prev1
        prev1 = curr
        curr = tmp
    }
    return prev1[bl]
}

private fun isAsciiVowel(c: Char): Boolean =
    c == 'a' || c == 'e' || c == 'i' || c == 'o' || c == 'u' || c == 'y'

/**
 * Consonant-skeleton / interior vowel-drop subsequence ("avngrs" -> "avengers", "shwshank" -> "shawshank",
 * "blindrs" -> "blinders", "jokr" -> "joker", "prk" -> "park"). Requires matching first and last letters,
 * >= 60% of letters in order, and only vowels omitted (so "hell"/"hello" and "home"/"homer" never collide).
 */
private fun isVowelDropSubseq(titleWord: String, queryWord: String, minQueryLen: Int): Boolean {
    val ql = queryWord.length
    val tl = titleWord.length
    if (ql < minQueryLen || ql >= tl) return false
    if (titleWord[0] != queryWord[0] || titleWord[tl - 1] != queryWord[ql - 1]) return false
    if (ql * 10 < tl * 6) return false
    for (i in 0 until tl) if (titleWord[i].isDigit()) return false
    for (i in 0 until ql) if (queryWord[i].isDigit()) return false
    var qi = 0
    for (ti in 0 until tl) {
        if (qi < ql && titleWord[ti] == queryWord[qi]) {
            qi++
        } else if (!isAsciiVowel(titleWord[ti])) {
            return false
        }
    }
    return qi == ql
}

/**
 * Two words the same, or a realistic human typo apart (Typesense/Meilisearch precision thresholds):
 * - Damerau-Levenshtein: 0 edits for <= 4 letters, 1 edit for 5..8 letters, 2 edits for >= 9 letters
 * - Exact phonetic + collapsed double letters ("fantom" <-> "phantom", "jurasic" <-> "jurassic", "shindlers" <-> "schindlers")
 * - Phonetic + 1 edit only on long words (>= 7 phonetic chars)
 * - Interior vowel-drop skeleton ("avngrs" -> "avengers", "shwshank" -> "shawshank", "blindrs" -> "blinders", "jokr" -> "joker")
 */
private fun searchSameWord(a: String, b: String, multiWord: Boolean = false, allowSubseq: Boolean = true): Boolean {
    if (a == b) return true
    val al = a.length
    val bl = b.length
    for (i in 0 until al) if (a[i].isDigit()) return false
    for (i in 0 until bl) if (b[i].isDigit()) return false
    val shorter = minOf(al, bl)
    val longer = maxOf(al, bl)
    if (shorter >= 5) {
        val most = if (longer >= 9) 2 else 1
        if (dlDistanceBounded(a, b, most) <= most) return true
    }
    if (shorter >= 4) {
        val pa = phoneticKey(a)
        val pb = phoneticKey(b)
        if (pa == pb && minOf(pa.length, pb.length) >= 4) return true
        if (minOf(pa.length, pb.length) >= 7 && dlDistanceBounded(pa, pb, 1) <= 1) return true
    }
    if (allowSubseq) {
        val subMin = if (multiWord) 3 else 4
        if (isVowelDropSubseq(a, b, subMin)) return true
    }
    return false
}

/** Two words the same, a slip forgiven only with [slips] */
private fun searchSame(a: String, b: String, slips: Boolean, multiWord: Boolean = false) =
    if (slips) searchSameWord(a, b, multiWord) else a == b

/** [query]'s words all in [name], each where the last one was found or after ([inOrder]), or anywhere */
private fun searchHasAll(name: List<String>, query: List<String>, inOrder: Boolean, slips: Boolean = true): Boolean {
    val multi = query.size >= 2
    var from = 0
    for (w in query) {
        val at = (if (inOrder) from else 0).let { start ->
            (start until name.size).firstOrNull { searchSame(name[it], w, slips, multi) }
        } ?: return false
        from = at + 1
    }
    return true
}

// (REV 62, joined words must fit in one word or cover whole words: "witchr" doesn't join "witch" and "revenge")
private fun searchJoined(name: List<String>, query: String): Boolean {
    if (name.any { query in it }) return true
    for (start in name.indices) {
        var offset = 0
        for (i in start until name.size) {
            val word = name[i]
            if (!query.startsWith(word, offset)) break
            offset += word.length
            if (offset == query.length) return true
        }
    }
    return false
}

private fun isAllDigits(s: String): Boolean = s.isNotEmpty() && s.all { it.isDigit() }

private fun wordPrefixOk(nameWord: String, queryWord: String, isLast: Boolean): Boolean {
    if (nameWord == queryWord) return true
    if (isAllDigits(queryWord)) return false
    val minLen = if (isLast) 2 else 3
    return queryWord.length >= minLen && nameWord.startsWith(queryWord)
}

/**
 * Multi-word prefix matching ("break bad" -> "Breaking Bad", "adv time" -> "Adventure Time",
 * "game thr" -> "Game of Thrones", "lord ring" -> "The Lord of the Rings"):
 * - 1.5: first query word matches title[0] and remaining query words prefix-match in order
 * - 2.5: all query words prefix-match in order anywhere in the title
 * - 3.02: all query words prefix-match in any order
 * - null: not a word-prefix match
 */
private fun searchWordPrefixTier(n: List<String>, k: List<String>): Double? {
    if (k.size < 2 || n.isEmpty()) return null
    var from = 0
    var firstIdx = -1
    var allOrdered = true
    for (qi in k.indices) {
        val kw = k[qi]
        val isLast = qi == k.lastIndex
        var found = -1
        for (ni in from until n.size) {
            if (wordPrefixOk(n[ni], kw, isLast)) {
                found = ni
                break
            }
        }
        if (found < 0) {
            allOrdered = false
            break
        }
        if (qi == 0) firstIdx = found
        from = found + 1
    }
    if (allOrdered) return if (firstIdx == 0) 1.5 else 2.5
    // Unordered word-prefix match (each title word used at most once)
    val used = BooleanArray(n.size)
    for (qi in k.indices) {
        val kw = k[qi]
        val isLast = qi == k.lastIndex
        var found = -1
        for (ni in n.indices) {
            if (!used[ni] && wordPrefixOk(n[ni], kw, isLast)) {
                found = ni
                break
            }
        }
        if (found < 0) return null
        used[found] = true
    }
    return 3.02
}

/** Checks if [abbr] equals the initials of [words] (directly or skipping tiny stopwords). */
private fun matchesInitials(words: List<String>, abbr: String): Boolean {
    if (abbr.length !in 2..6 || words.size < abbr.length) return false
    for (i in 0 until abbr.length) if (!abbr[i].isLetter()) return false
    if (words.size == abbr.length) {
        var exact = true
        for (i in words.indices) {
            if (words[i].isEmpty() || words[i][0] != abbr[i]) {
                exact = false
                break
            }
        }
        if (exact) return true
    }
    val sig = words.filter { it !in ACRONYM_SKIP }
    if (sig.size == abbr.length) {
        var exact = true
        for (i in sig.indices) {
            if (sig[i].isEmpty() || sig[i][0] != abbr[i]) {
                exact = false
                break
            }
        }
        if (exact) return true
    }
    // Leading initials of a longer title (e.g. "lotr" -> "Lord of the Rings: The Fellowship of the Ring")
    if (words.size > abbr.length) {
        var lead = true
        for (i in 0 until abbr.length) {
            if (words[i].isEmpty() || words[i][0] != abbr[i]) {
                lead = false
                break
            }
        }
        if (lead) return true
    }
    if (sig.size > abbr.length) {
        var lead = true
        for (i in 0 until abbr.length) {
            if (sig[i].isEmpty() || sig[i][0] != abbr[i]) {
                lead = false
                break
            }
        }
        if (lead) return true
    }
    return false
}

/** Trailing acronym token after matching prefix ("law and order svu" -> "Law & Order: Special Victims Unit"). */
private fun matchesTrailingAcronym(n: List<String>, k: List<String>): Boolean {
    if (k.size < 2) return false
    val abbr = k.last()
    if (abbr.length !in 2..5) return false
    val head = k.dropLast(1)
    if (n.size < head.size + abbr.length) return false
    for (i in head.indices) {
        if (n[i] != head[i]) return false
    }
    return matchesInitials(n.subList(head.size, n.size), abbr)
}

/**
 * How close a name is to what was typed (REV 54, rebuilt after the owner's "knight of the seven kingdoms" missed
 * "A Knight of the Seven Kingdoms"): compared by [searchCore]'s words.
 * 0: the same name, or one slip apart in a long word, or the same written together ("spiderman", "Spider-Man");
 * 1: the name starts with the words (the last may still be being typed: "dune par"), or prefix + trailing acronym ("law and order svu");
 * 2: the name has the words together, or all of them in order with others between;
 * 3: all of them in another order ("Shin Kitsune to Tanuki"), or the words inside a longer word;
 * 4: not all of them (a name with some is placed by [searchShare]).
 * Without [slips], every word must be as typed (what [searchPlace] ranks first, REV 60).
 */
private fun searchMatchPrepared(
    n: List<String>,
    nj: String,
    nNoSpace: String,
    k: List<String>,
    kj: String,
    kNoSpace: String,
    slips: Boolean,
): Int {
    if (k.isEmpty() || n.isEmpty()) return 4
    if (nj == kj || nNoSpace == kNoSpace) return 0
    val multi = k.size >= 2
    if (n.size == k.size) {
        var allSame = true
        for (i in n.indices) {
            if (!searchSame(n[i], k[i], slips, multi)) {
                allSame = false
                break
            }
        }
        if (allSame) return 0
    }
    if (slips && kNoSpace.length >= 6 && searchSameWord(nNoSpace, kNoSpace, allowSubseq = false)) return 0
    if (nj.startsWith(kj)) return 1
    if (matchesTrailingAcronym(n, k)) return 1
    if (n.size > k.size) {
        var allPrefix = true
        for (i in k.indices) {
            if (!searchSame(n[i], k[i], slips, multi)) {
                allPrefix = false
                break
            }
        }
        if (allPrefix) return 1
    }
    if (containsWholeWordSequence(nj, kj)) return 2
    if (k.size >= 2 && searchHasAll(n, k, inOrder = true, slips = slips)) return 2
    if (k.size >= 2 && searchHasAll(n, k, inOrder = false, slips = slips)) return 3
    if (searchJoined(n, kNoSpace)) return 3
    if (k.size == 1) {
        val kw = k[0]
        for (i in n.indices) if (searchSame(n[i], kw, slips)) return 2
    }
    return 4
}

/** Zero-alloc check equivalent to `" $nj ".contains(" $kj ")`. */
private fun containsWholeWordSequence(nj: String, kj: String): Boolean {
    val kLen = kj.length
    val nLen = nj.length
    if (kLen == 0 || kLen > nLen) return false
    var idx = nj.indexOf(kj)
    while (idx >= 0) {
        val leftOk = idx == 0 || nj[idx - 1] == ' '
        val end = idx + kLen
        val rightOk = end == nLen || nj[end] == ' '
        if (leftOk && rightOk) return true
        idx = nj.indexOf(kj, idx + 1)
    }
    return false
}

internal fun searchMatch(name: String, query: String, joins: Boolean = false, slips: Boolean = true): Int {
    val k = searchCore(query, joins)
    if (k.isEmpty()) return 4
    val n = searchCore(name, joins)
    if (n.isEmpty()) return 4
    val m = searchMatchPrepared(
        n, n.joinToString(" "), n.joinToString(""),
        k, k.joinToString(" "), k.joinToString(""),
        slips,
    )
    if (m < 4) return m
    val wp = searchWordPrefixTier(n, k)
    if (wp != null) return if (wp < 2.0) 1 else if (wp < 3.0) 2 else 3
    return 4
}

// (REV 62, with joining words kept: only look for a slip if there is no match as typed)
private fun searchWithJoinsPrepared(nt: PreparedText, qt: PreparedText): Int {
    val asTyped = searchMatchPrepared(nt.coreJoins, nt.coreJoinsJoined, nt.coreJoinsNoSpace, qt.coreJoins, qt.coreJoinsJoined, qt.coreJoinsNoSpace, slips = false)
    return if (asTyped < 4) asTyped else 4 + searchMatchPrepared(nt.coreJoins, nt.coreJoinsJoined, nt.coreJoinsNoSpace, qt.coreJoins, qt.coreJoinsJoined, qt.coreJoinsNoSpace, slips = true)
}

private fun searchExactNamePrepared(t: RankTitle, nt: PreparedText, qt: PreparedText): Boolean {
    if (qt.core.isNotEmpty() && nt.coreNoSpace == qt.coreNoSpace) return true
    val qy = qt.queryYear
    val wy = qt.withoutYear
    if (qy != null && wy != null && wy.core.isNotEmpty() && nt.coreNoSpace == wy.coreNoSpace) {
        val ty = searchYear(t)
        return ty == null || ty == qy
    }
    return false
}

private fun searchSharePrepared(nt: PreparedText, qt: PreparedText): Double {
    val own = qt.ownWords
    if (own.isEmpty()) return 0.0
    val words = nt.core
    var hits = 0
    for (i in own.indices) {
        val w = own[i]
        for (j in words.indices) {
            if (searchSameWord(words[j], w, multiWord = own.size >= 2) || wordPrefixOk(words[j], w, isLast = i == own.lastIndex)) {
                hits++
                break
            }
        }
    }
    return hits.toDouble() / own.size
}

private fun searchPlacePrepared(t: RankTitle, nt: PreparedText, qt: PreparedText, ai: Set<String>): Double {
    val asTyped = searchMatchPrepared(nt.core, nt.coreJoined, nt.coreNoSpace, qt.core, qt.coreJoined, qt.coreNoSpace, slips = false)
    if (asTyped < 4) return asTyped.toDouble()
    // Year-qualified query ("dune 1984", "oldboy 2013"): match title against query without year, rewarding matching year
    val qYear = qt.queryYear
    val qNoYear = qt.withoutYear
    if (qYear != null && qNoYear != null) {
        val wyTyped = searchMatchPrepared(nt.core, nt.coreJoined, nt.coreNoSpace, qNoYear.core, qNoYear.coreJoined, qNoYear.coreNoSpace, slips = false)
        val wyFuzzy = if (wyTyped < 4) wyTyped else searchMatchPrepared(nt.core, nt.coreJoined, nt.coreNoSpace, qNoYear.core, qNoYear.coreJoined, qNoYear.coreNoSpace, slips = true)
        if (wyFuzzy < 4) {
            val ty = searchYear(t)
            val yearMatches = ty == qYear
            return if (wyTyped < 4) {
                if (yearMatches) wyTyped.toDouble() else wyTyped.toDouble() + 1.05
            } else {
                if (yearMatches) 3.05 + .05 * wyFuzzy else 3.22
            }
        }
    }
    // Word-level prefix match ("break bad" -> "Breaking Bad", "adv time" -> "Adventure Time")
    searchWordPrefixTier(nt.core, qt.core)?.let { return it }
    val m = searchMatchPrepared(nt.core, nt.coreJoined, nt.coreNoSpace, qt.core, qt.coreJoined, qt.coreNoSpace, slips = true)
    if (m < 4) return 3.05 + .05 * m
    // Full-title acronym ("lotr" -> "The Lord of the Rings", "got" -> "Game of Thrones")
    if (qt.core.size == 1 && matchesInitials(nt.core, qt.core[0])) return 3.22
    val share = searchSharePrepared(nt, qt)
    return when {
        share > 0 -> 3.25 + .2 * (1 - share)
        (t.type + ":" + t.id) in ai -> 3.5
        else -> 4.0
    }
}

/**
 * The Top result's choices in [list]: the names that are the words typed. One a slip away ("Interstelar") only when
 * no eligible name has the words as typed: "Stream" is no Top result for "scream" when the addons have Scream 2 (REV 60).
 * With details in, leave little-known matches in the grid if a well-known match is available (REV 62).
 */
internal fun searchTops(list: List<RankTitle>, query: String, details: Map<String, JSONObject?> = emptyMap()): List<RankTitle> {
    if (list.isEmpty()) return emptyList()
    val qt = prepareText(query, extractYear = true)
    if (qt.core.isEmpty()) return emptyList()
    return searchTopsPrepared(list, qt, null, details)
}

private fun isTopTitleMatch(t: RankTitle, nt: PreparedText, qt: PreparedText, slips: Boolean): Boolean {
    if (searchMatchPrepared(nt.core, nt.coreJoined, nt.coreNoSpace, qt.core, qt.coreJoined, qt.coreNoSpace, slips = slips) == 0) return true
    val qYear = qt.queryYear
    val qNoYear = qt.withoutYear
    if (qYear != null && qNoYear != null && searchYear(t) == qYear) {
        if (searchMatchPrepared(nt.core, nt.coreJoined, nt.coreNoSpace, qNoYear.core, qNoYear.coreJoined, qNoYear.coreNoSpace, slips = slips) == 0) {
            return true
        }
    }
    return false
}

private fun hasAnyTitleMatch(t: RankTitle, nt: PreparedText, qt: PreparedText, slips: Boolean): Boolean {
    if (searchMatchPrepared(nt.core, nt.coreJoined, nt.coreNoSpace, qt.core, qt.coreJoined, qt.coreNoSpace, slips = slips) < 4) return true
    val qYear = qt.queryYear
    val qNoYear = qt.withoutYear
    if (qYear != null && qNoYear != null && searchYear(t) == qYear) {
        if (searchMatchPrepared(nt.core, nt.coreJoined, nt.coreNoSpace, qNoYear.core, qNoYear.coreJoined, qNoYear.coreNoSpace, slips = slips) < 4) {
            return true
        }
    }
    return false
}

private fun searchTopsPrepared(
    list: List<RankTitle>,
    qt: PreparedText,
    prepared: IdentityHashMap<RankTitle, PreparedText>?,
    details: Map<String, JSONObject?>,
): List<RankTitle> {
    if (list.isEmpty() || qt.core.isEmpty()) return emptyList()
    val pre = prepared ?: IdentityHashMap<RankTitle, PreparedText>(list.size).also { map ->
        for (t in list) map[t] = prepareText(t.name)
    }
    val hasKnownMatch = list.any { t ->
        if (!searchWellKnown(t, details)) return@any false
        val nt = pre[t] ?: prepareText(t.name).also { pre[t] = it }
        hasAnyTitleMatch(t, nt, qt, slips = true)
    }
    val eligible = if (hasKnownMatch) list.filterNot { searchLittleKnown(it, details) } else list
    val asTyped = eligible.any { t ->
        val nt = pre[t] ?: prepareText(t.name).also { pre[t] = it }
        hasAnyTitleMatch(t, nt, qt, slips = false)
    }
    val allowSlips = !asTyped
    return eligible.filter { t ->
        val nt = pre[t] ?: prepareText(t.name).also { pre[t] = it }
        isTopTitleMatch(t, nt, qt, slips = allowSlips)
    }
}

/**
 * An addon's AI search list (AIOMetadata's "AI Search", gemini.search, and the like): titles picked from what the words
 * describe ("movies like inception"), not titles named by them. They're results like any other, with no label (REV 49,
 * the owner's choice), and come after the titles whose names have the words, not last behind every other addon's
 * misses as their names alone would put them.
 */
internal fun veraAiRow(r: RankRow): Boolean = veraAiCatalog(r.key.substringAfterLast('/'), r.name)

private val AI_CATALOG_ID = Regex("""(^|[._-])(ai|gemini|gpt|openai|llm)([._-]|$)""", RegexOption.IGNORE_CASE)
private val AI_CATALOG_NAME = Regex("""\bAI\b""")

/** An addon's AI search list (AIOMetadata's "AI Search", gemini.search…), by its catalog id or name */
internal fun veraAiCatalog(id: String, name: String): Boolean = AI_CATALOG_ID.containsMatchIn(id) || AI_CATALOG_NAME.containsMatchIn(name)

private fun isRowPending(state: String): Boolean = state == "Loading" || state == "None"

/**
 * Whether typed Search still waits on its lists. An AI search list can take 20 s or more the first time a query is asked
 * (its server asks the AI, then keeps the answer): it's waited for only while nothing else has found anything, and joins
 * the results when it comes (REV 118). Any other list that's late is treated the same (Row.late, REV 121).
 */
internal fun searchWaiting(results: List<RankRow>): Boolean {
    val pending = results.filter { isRowPending(it.state) }
    if (pending.isEmpty()) return false
    if (pending.any { !veraAiRow(it) && !it.late }) return true
    // (an addon's notice isn't a title found; a kids profile's row still deciding some titles shows the others)
    return results.none { it.items.any { t -> !veraAddonNotice(t) } }
}

/** Another search list still coming after Search stopped waiting on it (REV 121) */
internal fun searchLatePending(results: List<RankRow>): Boolean =
    results.any { it.late && !veraAiRow(it) && isRowPending(it.state) }

/** An AI search list still coming while the rest has answered */
internal fun searchAiPending(results: List<RankRow>): Boolean =
    results.any { isRowPending(it.state) && veraAiRow(it) }

/** The results that came from an AI search list (type:id) */
internal fun searchAiKeys(results: List<RankRow>): Set<String> =
    results.filter(::veraAiRow).flatMapTo(HashSet()) { r -> r.items.map { it.type + ":" + it.id } }

/**
 * A name that has one of the words a description is made of ("movies like inception": Inception), the everyday ones
 * left out (movies, like, about…): it isn't a match for the whole words, but it's what the words name, so it comes
 * before an AI list's picks (the review's finding: The Matrix came before Inception)
 */
private val SEARCH_PLAIN = setOf("movie", "movies", "film", "films", "show", "shows", "series", "anime", "like", "about", "with", "from", "that", "this", "where", "some", "good", "best", "the", "and", "for")

/** Every result once, best match first; equal matches keep each addon row's own order, taken in turn */
internal fun searchRanked(results: List<RankRow>, query: String): List<RankTitle> {
    val ai = searchAiKeys(results)
    val qt = prepareText(query, withOwnWords = true, extractYear = true)
    return searchRankedPrepared(results, qt, ai, null)
}

private class RankedEntry(
    val title: RankTitle,
    val place: Double,
    val withJoins: Int,
    val notExact: Boolean,
)

private fun searchRankedPrepared(
    results: List<RankRow>,
    qt: PreparedText,
    ai: Set<String>,
    preparedOut: IdentityHashMap<RankTitle, PreparedText>?,
): List<RankTitle> {
    val maxLen = results.maxOfOrNull { it.items.size } ?: 0
    if (maxLen == 0) return emptyList()
    val seen = HashSet<String>()
    val entries = ArrayList<RankedEntry>()
    for (i in 0 until maxLen) {
        for (r in results) {
            val t = r.items.getOrNull(i) ?: continue
            if (veraAddonNoticeName(t.name)) continue
            if (!seen.add(t.type + ":" + t.id)) continue
            val nt = prepareText(t.name)
            if (preparedOut != null) preparedOut[t] = nt
            entries.add(
                RankedEntry(
                    title = t,
                    place = searchPlacePrepared(t, nt, qt, ai),
                    withJoins = searchWithJoinsPrepared(nt, qt),
                    notExact = !searchExactNamePrepared(t, nt, qt),
                ),
            )
        }
    }
    // (an AI list's pick whose name doesn't have the words: after every name that does, before other misses)
    // (equal places: the name that also matches with its joining words kept first; "x" joins "Spy x Family", so
    // "X-Men" and "Men" are both "men" without them. REV 59, the review's finding)
    entries.sortWith(
        compareBy<RankedEntry> { it.place }
            .thenBy { it.withJoins }
            .thenBy { it.notExact },
    )
    return entries.map { it.title }
}

/**
 * An addon's notice dressed as a title, as "⚠️ Search unavailable" (REV 44, the UX audit: it was the "1 title" of a
 * search with no match): not a result, and not counted. The line over the results says an addon couldn't search.
 */
internal fun veraAddonNoticeName(name: String): Boolean {
    val n = name.trimStart()
    for (prefix in ADDON_NOTICE_PREFIXES) {
        if (n.startsWith(prefix)) return true
    }
    return false
}

internal fun veraAddonNotice(t: RankTitle): Boolean = veraAddonNoticeName(t.name)

// (REV 62, only an IMDb id that was looked up can have too few votes. An anime addon's own id has no vote count here.)
private fun searchVotes(t: RankTitle, details: Map<String, JSONObject?>): Double? {
    if (!t.id.startsWith("tt") || !details.containsKey(t.id)) return null
    return details[t.id]?.optDouble("votes", 0.0)?.takeIf { it.isFinite() && it > 0 } ?: 0.0
}

private fun searchLittleKnown(t: RankTitle, details: Map<String, JSONObject?>) =
    searchVotes(t, details)?.let { it < 25 } == true

private fun searchWellKnown(t: RankTitle, details: Map<String, JSONObject?>) =
    (searchVotes(t, details) ?: 0.0) >= 1000

private class BestEntry(
    val title: RankTitle,
    val bestPlace: Double,
    val place: Double,
    val withJoins: Int,
    val notExact: Boolean,
    val score: Double,
)

/**
 * Best match once TMDB's details are in. When a well-known title has the words, put little-known matches behind
 * the other matches (REV 62, "frieren"). Use popularity and addon order to break ties between equally close names.
 */
internal fun searchBest(list: List<RankTitle>, query: String, details: Map<String, JSONObject?>, ai: Set<String> = emptySet()): List<RankTitle> {
    if (list.isEmpty()) return emptyList()
    val qt = prepareText(query, withOwnWords = true, extractYear = true)
    return searchBestPrepared(list, qt, null, details, ai)
}

private fun searchBestPrepared(
    list: List<RankTitle>,
    qt: PreparedText,
    prepared: IdentityHashMap<RankTitle, PreparedText>?,
    details: Map<String, JSONObject?>,
    ai: Set<String>,
): List<RankTitle> {
    if (list.isEmpty()) return emptyList()
    fun known(t: RankTitle): Double {
        // (not looked up, as an anime addon's own ids: neither pushed up nor down)
        if (!t.id.startsWith("tt") || !details.containsKey(t.id)) return 2.5
        val d = details[t.id] ?: return .5 // (not on TMDB at all: little known)
        val votes = searchVotes(t, details) ?: 0.0
        val popularity = d.optDouble("popularity", 0.0).takeIf { it.isFinite() && it > 0 } ?: 0.0
        return log10(votes + 1) + .6 * log10(popularity + 1)
    }
    val n = list.size
    val preList = ArrayList<PreparedText>(n)
    val places = DoubleArray(n)
    var hasKnownMatch = false
    for (i in 0 until n) {
        val t = list[i]
        val nt = prepared?.get(t) ?: prepareText(t.name)
        preList.add(nt)
        val p = searchPlacePrepared(t, nt, qt, ai)
        places[i] = p
        if (!hasKnownMatch && p < 3.25 && searchWellKnown(t, details)) hasKnownMatch = true
    }
    val entries = ArrayList<BestEntry>(n)
    for (i in 0 until n) {
        val t = list[i]
        val nt = preList[i]
        val p = places[i]
        // (after full matches, including slips, and before matches with only some of the words)
        val bp = if (hasKnownMatch && p < 3.25 && searchLittleKnown(t, details)) 3.21 else p
        entries.add(
            BestEntry(
                title = t,
                bestPlace = bp,
                place = p,
                withJoins = searchWithJoinsPrepared(nt, qt),
                notExact = !searchExactNamePrepared(t, nt, qt),
                score = known(t) + .8 / (1 + i / 5.0),
            ),
        )
    }
    entries.sortWith(
        compareBy<BestEntry> { it.bestPlace }
            .thenBy { it.place }
            .thenBy { it.withJoins }
            .thenBy { it.notExact }
            .thenByDescending { it.score },
    )
    return entries.map { it.title }
}

internal fun searchYear(t: RankTitle) = t.year?.take(4)?.toIntOrNull()

object VeraSearchRankingCore {
    private const val EMPTY_RESULT =
        """{"top":null,"rows":[],"noneMatch":false,"waiting":false,"latePending":false,"aiPending":false,"notices":0}"""

    private fun JSONObject.str(key: String): String =
        if (isNull(key)) "" else optString(key, "")

    private fun parseDetails(obj: JSONObject?): Map<String, JSONObject?> {
        if (obj == null) return emptyMap()
        val out = HashMap<String, JSONObject?>(obj.length())
        val keys = obj.keys()
        while (keys.hasNext()) {
            val id = keys.next()
            out[id] = if (obj.isNull(id)) null else obj.getJSONObject(id)
        }
        return out
    }

    private fun parseGenres(arr: JSONArray?): List<String> {
        if (arr == null || arr.length() == 0) return emptyList()
        val out = ArrayList<String>(arr.length())
        for (i in 0 until arr.length()) {
            if (arr.isNull(i)) continue
            val g = arr.opt(i) as? String
            if (!g.isNullOrEmpty()) out.add(g)
        }
        return out
    }

    /**
     * Ranks search rows passed from WebView JS as either a JSON array `[ ...rows ]` or
     * `{ "rows": [...], "details": { "tt...": { "votes": ..., "popularity": ... } | null } }`.
     * Returns JSON `{ "top": obj|null, "rows": [...], "noneMatch": bool, "waiting": bool,
     * "latePending": bool, "aiPending": bool, "notices": int }`.
     */
    fun rankSearchJson(query: String, rowsJson: String): String {
        return try {
            val trimmed = rowsJson.trim()
            if (trimmed.isEmpty()) return EMPTY_RESULT

            val rowsArr: JSONArray
            val details: Map<String, JSONObject?>
            when {
                trimmed.startsWith("[") -> {
                    rowsArr = JSONArray(trimmed)
                    details = emptyMap()
                }
                trimmed.startsWith("{") -> {
                    val root = JSONObject(trimmed)
                    rowsArr = if (root.has("rows") && !root.isNull("rows")) root.getJSONArray("rows") else JSONArray()
                    val detailsObj = if (root.has("details") && !root.isNull("details")) root.getJSONObject("details") else null
                    details = parseDetails(detailsObj)
                }
                else -> return EMPTY_RESULT
            }

            val rawByTitle = IdentityHashMap<RankTitle, JSONObject>()
            val sourceByTitle = IdentityHashMap<RankTitle, Pair<Int, Int>>()
            val rows = ArrayList<RankRow>(rowsArr.length())
            for (i in 0 until rowsArr.length()) {
                val r = rowsArr.optJSONObject(i) ?: continue
                val state = if (r.has("state") && !r.isNull("state")) r.str("state") else "Ready"
                val itemsArr = r.optJSONArray("items")
                val items = ArrayList<RankTitle>(itemsArr?.length() ?: 0)
                if (itemsArr != null) {
                    for (j in 0 until itemsArr.length()) {
                        val o = itemsArr.optJSONObject(j) ?: continue
                        val t = RankTitle(
                            id = o.str("id"),
                            type = o.str("type"),
                            name = o.str("name"),
                            year = o.str("year").takeIf { it.isNotEmpty() },
                            genres = parseGenres(o.optJSONArray("genres")),
                        )
                        rawByTitle[t] = o
                        sourceByTitle[t] = i to j
                        items.add(t)
                    }
                }
                rows.add(
                    RankRow(
                        key = r.str("key"),
                        name = r.str("name"),
                        state = state,
                        items = items,
                        late = r.optBoolean("late", false),
                    ),
                )
            }

            val ai = searchAiKeys(rows)
            val qt = prepareText(query, withOwnWords = true, extractYear = true)
            val prepared = IdentityHashMap<RankTitle, PreparedText>(rawByTitle.size)
            val ranked = searchRankedPrepared(rows, qt, ai, prepared)
            val kept = searchBestPrepared(ranked, qt, prepared, details, ai)
            val top = searchTopsPrepared(kept, qt, prepared, details).firstOrNull()
            val waiting = searchWaiting(rows)
            val latePending = searchLatePending(rows)
            val aiPending = searchAiPending(rows)
            val notices = rows.count { r -> r.items.any { veraAddonNoticeName(it.name) } }
            val noneMatch = !waiting && !latePending && kept.isNotEmpty() && kept.none { t ->
                val nt = prepared[t] ?: prepareText(t.name)
                searchPlacePrepared(t, nt, qt, ai) < 3.25
            }

            fun emitTitle(t: RankTitle): JSONObject {
                val raw = rawByTitle.getValue(t)
                val copy = JSONObject()
                val keys = raw.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    copy.put(k, raw.opt(k))
                }
                val src = sourceByTitle[t]
                if (src != null) {
                    copy.put("rowIndex", src.first)
                    copy.put("itemIndex", src.second)
                }
                return copy
            }

            val outRows = JSONArray()
            for (t in kept) outRows.put(emitTitle(t))

            JSONObject()
                .put("top", if (top != null) emitTitle(top) else JSONObject.NULL)
                .put("rows", outRows)
                .put("noneMatch", noneMatch)
                .put("waiting", waiting)
                .put("latePending", latePending)
                .put("aiPending", aiPending)
                .put("notices", notices)
                .toString()
        } catch (_: Throwable) {
            EMPTY_RESULT
        }
    }
}
