package standin

/** %41 as A. A % that isn't followed by two hex digits stays, or with [strict] is an error */
internal fun percentDecode(s: String, plusIsSpace: Boolean = false, strict: Boolean = false): String {
    if (s.none { it == '%' || (plusIsSpace && it == '+') }) return s
    val out = StringBuilder(s.length)
    var bytes = ByteArray(0)
    fun flush() { if (bytes.isNotEmpty()) { out.append(bytes.decodeToString()); bytes = ByteArray(0) } }
    var i = 0
    while (i < s.length) {
        val c = s[i]
        val hex = if (c == '%' && i + 2 < s.length) hexOf(s[i + 1]) * 16 + hexOf(s[i + 2]) else -1
        when {
            c == '%' && hex >= 0 -> { bytes += hex.toByte(); i += 3; continue }
            c == '%' && strict -> throw IllegalArgumentException("Illegal % in \"$s\"")
        }
        flush()
        out.append(if (c == '+' && plusIsSpace) ' ' else c)
        i++
    }
    flush()
    return out.toString()
}

private fun hexOf(c: Char): Int = when (c) { in '0'..'9' -> c - '0'; in 'a'..'f' -> c - 'a' + 10; in 'A'..'F' -> c - 'A' + 10; else -> -1000 }
