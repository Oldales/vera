package standin

import java.text.Normalizer

// Only for the tests on Linux and Windows: English and UTC, and Unicode's tables as Java has them (build.gradle.kts writes them)

internal actual fun phoneLanguage(): String = "en-US"

private class Tables(canonical: String, compatible: String, marks: String) {
    val canonical = map(canonical)
    val compatible = map(compatible)
    /** Combining marks: which comes first when a letter has more than one */
    val order = HashMap<Int, Int>().apply { marks.split(' ').forEachIndexed { i, group -> group.split(',').forEach { if (it.isNotEmpty()) put(it.toInt(36), i + 1) } } }
    val pairs = HashMap<String, Int>().apply { this@Tables.canonical.forEach { (c, to) -> if (points(to).size > 1) put(to, c) } }

    private fun map(text: String) = HashMap<Int, String>().apply {
        for (entry in text.split(' ')) if (entry.isNotEmpty()) {
            val (from, to) = entry.split('=')
            put(from.toInt(36), to.split(',').joinToString("") { codePoint(it.toInt(36)) })
        }
    }
}

private val tables by lazy { Tables(UNICODE_NFD, UNICODE_NFKD, UNICODE_MARKS) }

private fun points(s: String): List<Int> {
    val out = ArrayList<Int>(s.length)
    var i = 0
    while (i < s.length) {
        val pair = s[i].isHighSurrogate() && i + 1 < s.length && s[i + 1].isLowSurrogate()
        out += if (pair) 0x10000 + ((s[i].code - 0xD800) shl 10) + (s[i + 1].code - 0xDC00) else s[i].code
        i += if (pair) 2 else 1
    }
    return out
}

internal actual fun normalized(text: String, form: Normalizer.Form): String {
    val map = if (form == Normalizer.Form.NFD) tables.canonical else tables.compatible
    val out = ArrayList<Int>()
    for (p in points(text)) {
        if (p in 0xAC00..0xD7A3) {
            val s = p - 0xAC00
            out += 0x1100 + s / 588
            out += 0x1161 + s % 588 / 28
            if (s % 28 != 0) out += 0x11A7 + s % 28
        } else out += map[p]?.let(::points) ?: listOf(p)
    }
    var i = 0
    while (i < out.size) {
        if (tables.order[out[i]] == null) { i++; continue }
        var end = i
        while (end < out.size && tables.order[out[end]] != null) end++
        val run = out.subList(i, end).sortedBy { tables.order.getValue(it) }
        run.forEachIndexed { k, p -> out[i + k] = p }
        i = end
    }
    if (form != Normalizer.Form.NFKC) return out.joinToString("") { codePoint(it) }
    // (enough for these tests: a letter and the marks right after it)
    val joined = ArrayList<Int>()
    for (p in out) {
        val both = joined.lastOrNull()?.let { tables.pairs[codePoint(it) + codePoint(p)] }
        if (both != null) joined[joined.lastIndex] = both else joined += p
    }
    return joined.joinToString("") { codePoint(it) }
}

private val MONTHS = listOf("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
private const val DAY = 86_400_000L

internal actual fun dateText(ms: Long, pattern: String, language: String): String {
    // (days to a date: Howard Hinnant's civil_from_days)
    val z = ms.floorDiv(DAY) + 719_468
    val era = z.floorDiv(146_097L)
    val doe = z - era * 146_097
    val yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365
    val doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
    val mp = (5 * doy + 2) / 153
    val d = doy - (153 * mp + 2) / 5 + 1
    val m = (if (mp < 10) mp + 3 else mp - 9).toInt()
    val y = yoe + era * 400 + (if (m <= 2) 1 else 0)
    return when (pattern) {
        "yyyy-MM-dd" -> "${y.toString().padStart(4, '0')}-${m.toString().padStart(2, '0')}-${d.toString().padStart(2, '0')}"
        "d MMM yyyy" -> "$d ${MONTHS[m - 1]} $y"
        "MMM d" -> "${MONTHS[m - 1]} $d"
        else -> throw IllegalArgumentException("$pattern isn't built for the tests (Platform.other.kt)")
    }
}

internal actual fun dateFrom(text: String, pattern: String, language: String): Long? {
    require(pattern == "yyyy-MM-dd") { "$pattern isn't built for the tests (Platform.other.kt)" }
    val (y, m, d) = Regex("^(\\d{4})-(\\d{1,2})-(\\d{1,2})").find(text)?.destructured?.toList()?.map { it.toLong() } ?: return null
    val yy = if (m <= 2) y - 1 else y
    val era = yy.floorDiv(400L)
    val yoe = yy - era * 400
    val doy = (153 * (if (m > 2) m - 3 else m + 9) + 2) / 5 + d - 1
    return (era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468) * DAY
}

internal actual fun numberText(n: Long, language: String): String {
    val digits = kotlin.math.abs(n).toString()
    return (if (n < 0) "-" else "") + digits.reversed().chunked(3).joinToString(",").reversed()
}
