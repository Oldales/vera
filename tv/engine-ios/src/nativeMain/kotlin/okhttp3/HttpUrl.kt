package okhttp3

import java.text.Normalizer
import standin.codePoint
import standin.percentDecode

/**
 * OkHttp's web address, as OkHttp 4.12 reads one: which site an address really goes to is decided here, so what it takes, what
 * it refuses and how it writes it back are the same (`EngineStandInsTest` asks both).
 */
class HttpUrl internal constructor(
    val scheme: String,
    private val encodedUsername: String,
    private val encodedPassword: String,
    val host: String,
    val port: Int,
    private val segments: List<String>,
    val encodedQuery: String?,
    private val encodedFragment: String?,
) {
    val isHttps get() = scheme == "https"
    val username: String get() = percentDecode(encodedUsername)
    val password: String get() = percentDecode(encodedPassword)
    val encodedPath: String get() = "/" + segments.joinToString("/")
    val pathSegments: List<String> get() = segments.map { percentDecode(it) }
    val query: String? get() = encodedQuery?.let { percentDecode(it, plusIsSpace = true) }

    val querySize: Int get() = encodedQuery?.let { q -> q.count { it == '&' } + 1 } ?: 0
    val queryParameterNames: Set<String> get() =
        encodedQuery?.split("&")?.mapTo(LinkedHashSet()) { percentDecode(it.substringBefore('='), plusIsSpace = true) } ?: emptySet()

    /** Where a link on this address leads; null when it isn't the web */
    fun resolve(link: String): HttpUrl? = parse(link.trim { it in SPACE }, this)

    fun queryParameter(name: String): String? {
        for (part in encodedQuery?.split("&") ?: return null) {
            val at = part.indexOf('=')
            if (percentDecode(if (at < 0) part else part.substring(0, at), plusIsSpace = true) == name) {
                return if (at < 0) null else percentDecode(part.substring(at + 1), plusIsSpace = true)
            }
        }
        return null
    }

    fun newBuilder() = Builder(this)

    override fun toString() = buildString {
        append(scheme).append("://")
        if (encodedUsername.isNotEmpty() || encodedPassword.isNotEmpty()) {
            append(encodedUsername)
            if (encodedPassword.isNotEmpty()) append(':').append(encodedPassword)
            append('@')
        }
        if (':' in host) append('[').append(host).append(']') else append(host)
        if (port != defaultPort(scheme)) append(':').append(port)
        append(encodedPath)
        if (encodedQuery != null) append('?').append(encodedQuery)
        if (encodedFragment != null) append('#').append(encodedFragment)
    }

    override fun equals(other: Any?) = other is HttpUrl && other.toString() == toString()
    override fun hashCode() = toString().hashCode()

    class Builder internal constructor(private val from: HttpUrl) {
        private val segments = from.segments.toMutableList()
        private var query = from.encodedQuery
        private var fragment = from.encodedFragment

        fun fragment(text: String?) = apply { fragment = text?.let { encode(it, "", encoded = false, unicode = true) } }
        fun encodedPath(path: String) = apply {
            require(path.startsWith("/")) { "unexpected encodedPath: $path" }
            segments.clear()
            segments += pathOf(path)
        }
        fun addPathSegment(segment: String) = apply { push(segments, segment, last = true, encoded = false) }
        fun addQueryParameter(name: String, value: String?) = apply {
            val added = encode(name, QUERY_PART, encoded = false, plus = true) + (value?.let { "=" + encode(it, QUERY_PART, encoded = false, plus = true) } ?: "")
            query = query?.let { "$it&$added" } ?: added
        }
        fun build() = HttpUrl(from.scheme, from.encodedUsername, from.encodedPassword, from.host, from.port, segments.toList(), query, fragment)
    }

    companion object {
        private const val NAME = " \"':;<=>@[]^`{}|/\\?#"
        private const val PATH = " \"<>^`{}|/\\?#"
        private const val QUERY = " \"'<>#"
        private const val QUERY_PART = " !\"#$&'(),/:;<=>?@[]\\^`{|}~"
        private const val SPACE = "\t\n\u000C\r "

        fun defaultPort(scheme: String) = when (scheme) { "http" -> 80; "https" -> 443; else -> -1 }

        fun String.toHttpUrlOrNull(): HttpUrl? = parse(trim { it in SPACE })

        fun String.toHttpUrl(): HttpUrl = toHttpUrlOrNull() ?: throw IllegalArgumentException("Not a web address: $this")

        /** [base]: the address this one is a link on */
        private fun parse(s: String, base: HttpUrl? = null): HttpUrl? {
            val scheme = when {
                s.startsWith("https:", ignoreCase = true) -> "https"
                s.startsWith("http:", ignoreCase = true) -> "http"
                base == null || hasScheme(s) -> return null
                else -> base.scheme
            }
            var at = if (s.startsWith("$scheme:", ignoreCase = true)) scheme.length + 1 else 0
            if (base != null && base.scheme == scheme && s.drop(at).takeWhile { it == '/' || it == '\\' }.length < 2) return base.led(s.substring(at))
            while (at < s.length && (s[at] == '/' || s[at] == '\\')) at++
            var username = ""
            var password = ""
            var seenName = false
            var seenPassword = false
            while (true) {
                val end = s.indexOfAny(charArrayOf('@', '/', '\\', '?', '#'), at).let { if (it < 0) s.length else it }
                if (end < s.length && s[end] == '@') {
                    // (a site's name comes after the last @: "http://good.example@bad.example/" goes to bad.example)
                    val part = s.substring(at, end)
                    if (!seenPassword) {
                        val colon = part.indexOf(':')
                        val name = encode(if (colon < 0) part else part.substring(0, colon), NAME, encoded = true)
                        username = if (seenName) "$username%40$name" else name
                        if (colon >= 0) {
                            seenPassword = true
                            password = encode(part.substring(colon + 1), NAME, encoded = true)
                        }
                        seenName = true
                    } else {
                        password += "%40" + encode(part, NAME, encoded = true)
                    }
                    at = end + 1
                    continue
                }
                val site = s.substring(at, end)
                val colon = portColon(site)
                val host = hostOf(percentDecode(if (colon < 0) site else site.substring(0, colon))) ?: return null
                val port =
                    if (colon < 0 || colon + 1 == site.length) if (colon < 0) defaultPort(scheme) else return null
                    else site.substring(colon + 1).filterNot { it in SPACE && it != ' ' }.takeIf { p -> p.all { it in '0'..'9' } }?.toIntOrNull()?.takeIf { it in 1..65535 } ?: return null
                val hash = s.indexOf('#', end).let { if (it < 0) s.length else it }
                val ask = s.indexOf('?', end).let { if (it < 0 || it > hash) hash else it }
                return HttpUrl(
                    scheme, username, password, host, port, pathOf(s.substring(end, ask)),
                    if (ask < hash) encode(s.substring(ask + 1, hash), QUERY, encoded = true, plus = true) else null,
                    if (hash < s.length) encode(s.substring(hash + 1), "", encoded = true, unicode = true) else null,
                )
            }
        }

        /** "ftp:…", "javascript:…" */
        private fun hasScheme(s: String): Boolean {
            val colon = s.indexOf(':')
            return colon > 0 && s[0].let { it in 'a'..'z' || it in 'A'..'Z' } &&
                s.take(colon).all { it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' || it == '+' || it == '-' || it == '.' }
        }

        /** This site with another path, or the same with another query */
        private fun HttpUrl.led(link: String): HttpUrl {
            val hash = link.indexOf('#').let { if (it < 0) link.length else it }
            val ask = link.indexOf('?').let { if (it < 0 || it > hash) hash else it }
            val path = link.substring(0, ask)
            return HttpUrl(
                scheme, encodedUsername, encodedPassword, host, port,
                when {
                    path.isEmpty() -> segments
                    path[0] == '/' || path[0] == '\\' -> pathOf(path)
                    else -> pathOf(path, (segments.dropLast(1) + "").toMutableList())
                },
                if (ask < hash) encode(link.substring(ask + 1, hash), QUERY, encoded = true, plus = true) else if (ask == 0) encodedQuery else null,
                if (hash < link.length) encode(link.substring(hash + 1), "", encoded = true, unicode = true) else null,
            )
        }

        /** Where the port's colon is: not one inside an IPv6 address's brackets */
        private fun portColon(site: String): Int {
            var inside = false
            site.forEachIndexed { i, c -> when (c) { '[' -> inside = true; ']' -> inside = false; ':' -> if (!inside) return i } }
            return -1
        }

        private fun pathOf(path: String, out: MutableList<String> = mutableListOf("")): List<String> {
            if (path.isEmpty()) return out
            var at = if (path[0] == '/' || path[0] == '\\') 1 else 0
            while (at <= path.length) {
                val end = path.indexOfAny(charArrayOf('/', '\\'), at).let { if (it < 0) path.length else it }
                if (at == path.length) break
                push(out, path.substring(at, end), last = end == path.length, encoded = true)
                at = end + 1
            }
            return out
        }

        private fun push(out: MutableList<String>, raw: String, last: Boolean, encoded: Boolean) {
            val segment = encode(raw, PATH, encoded)
            when (segment.lowercase()) {
                ".", "%2e" -> return
                "..", "%2e.", ".%2e", "%2e%2e" -> {
                    // (up one, never above the site)
                    if (out.removeAt(out.lastIndex).isEmpty() && out.isNotEmpty()) out[out.lastIndex] = "" else out.add("")
                    return
                }
            }
            if (out.last().isEmpty()) out[out.lastIndex] = segment else out.add(segment)
            if (!last) out.add("")
        }

        /** [encoded]: it's percent-encoded already as far as its writer knew, so a % stays as it is */
        private fun encode(s: String, set: String, encoded: Boolean, plus: Boolean = false, unicode: Boolean = false): String {
            if (s.all { it.code in 0x20..0x7E && it !in set && it != '%' && it != '+' }) return s
            val out = StringBuilder()
            var i = 0
            while (i < s.length) {
                val pair = s[i].isHighSurrogate() && i + 1 < s.length && s[i + 1].isLowSurrogate()
                val c = s[i]
                val text = if (pair) s.substring(i, i + 2) else c.toString()
                i += text.length
                when {
                    encoded && c in SPACE && c != ' ' -> {}
                    c == '+' && plus -> out.append(if (encoded) "+" else "%2B")
                    c.code < 0x20 || c.code == 0x7F || (c.code >= 0x80 && !unicode) || c in set || (c == '%' && !encoded) ->
                        text.encodeToByteArray().forEach { b -> out.append('%').append(HEX[b.toInt() shr 4 and 15]).append(HEX[b.toInt() and 15]) }
                    else -> out.append(text)
                }
            }
            return out.toString()
        }

        private const val HEX = "0123456789ABCDEF"

        private fun hostOf(name: String): String? {
            if (':' in name) return ip6(name.removeSurrounding("[", "]"))
            val ascii = name.split(Regex("[.\u3002\uFF0E\uFF61]")).map { label -> asciiLabel(label) ?: return null }.joinToString(".").lowercase()
            if (ascii.isEmpty() || ascii.any { it.code <= 0x1F || it.code >= 0x7F || it in " #%/:?@[\\]" }) return null
            return ascii
        }

        /** "münchen" as "xn--mnchen-3ya" (RFC 3492) */
        private fun asciiLabel(label: String): String? {
            if (label.all { it.code < 0x80 }) return label.takeIf { it.length <= 63 }
            val points = ArrayList<Int>()
            val text = Normalizer.normalize(label.lowercase(), Normalizer.Form.NFKC).lowercase()
            var i = 0
            while (i < text.length) {
                val pair = text[i].isHighSurrogate() && i + 1 < text.length && text[i + 1].isLowSurrogate()
                if (!pair && text[i].isSurrogate()) return null
                points += if (pair) 0x10000 + ((text[i].code - 0xD800) shl 10) + (text[i + 1].code - 0xDC00) else text[i].code
                i += if (pair) 2 else 1
            }
            if (points.all { it < 0x80 }) return points.joinToString("") { codePoint(it) }.takeIf { it.length <= 63 }
            val out = StringBuilder("xn--")
            points.filter { it < 0x80 }.forEach { out.append(it.toChar()) }
            val basic = out.length - 4
            if (basic > 0) out.append('-')
            var n = 128
            var delta = 0
            var bias = 72
            var done = basic
            while (done < points.size) {
                val next = points.filter { it >= n }.min()
                delta += (next - n) * (done + 1)
                n = next
                for (p in points) {
                    if (p < n) delta++
                    if (p != n) continue
                    var q = delta
                    var k = 36
                    while (true) {
                        val t = (k - bias).coerceIn(1, 26)
                        if (q < t) break
                        out.append(digit(t + (q - t) % (36 - t)))
                        q = (q - t) / (36 - t)
                        k += 36
                    }
                    out.append(digit(q))
                    delta = if (done == basic) delta / 700 else delta / 2
                    delta += delta / (done + 1)
                    var steps = 0
                    while (delta > 455) { delta /= 35; steps += 36 }
                    bias = steps + 36 * delta / (delta + 38)
                    delta = 0
                    done++
                }
                delta++
                n++
            }
            return out.toString().takeIf { it.length <= 63 }
        }

        private fun digit(d: Int) = if (d < 26) 'a' + d else '0' + (d - 26)

        /** An IPv6 address in its shortest form; nil when it isn't one */
        private fun ip6(text: String): String? {
            val halves = text.split("::")
            if (halves.size > 2) return null
            fun groups(half: String): List<Int>? {
                if (half.isEmpty()) return emptyList()
                val out = ArrayList<Int>()
                val parts = half.split(":")
                parts.forEachIndexed { i, part ->
                    if ('.' in part) {
                        if (i != parts.lastIndex) return null
                        val four = part.split(".").map { n -> n.takeIf { it.length in 1..3 && it.all { c -> c in '0'..'9' } && (it.length == 1 || it[0] != '0') }?.toInt()?.takeIf { it < 256 } ?: return null }
                        if (four.size != 4) return null
                        out += four[0] * 256 + four[1]
                        out += four[2] * 256 + four[3]
                    } else {
                        out += part.takeIf { it.length in 1..4 }?.toIntOrNull(16)?.takeIf { part[0] != '-' && part[0] != '+' } ?: return null
                    }
                }
                return out
            }
            val head = groups(halves[0]) ?: return null
            val tail = if (halves.size == 2) groups(halves[1]) ?: return null else emptyList()
            val missing = 8 - head.size - tail.size
            if (if (halves.size == 2) missing < 1 else missing != 0) return null
            val all = head + List(if (halves.size == 2) missing else 0) { 0 } + tail
            // (::ffff:1.2.3.4 is that IPv4 address)
            if (all.take(5).all { it == 0 } && all[5] == 0xFFFF) return "${all[6] shr 8}.${all[6] and 255}.${all[7] shr 8}.${all[7] and 255}"
            var best = -1
            var length = 0
            var i = 0
            while (i < 8) {
                var j = i
                while (j < 8 && all[j] == 0) j++
                if (j - i > length && j - i >= 2) { best = i; length = j - i }
                i = maxOf(j, i + 1)
            }
            val words = all.map { it.toString(16) }
            return if (best < 0) words.joinToString(":") else words.take(best).joinToString(":") + "::" + words.drop(best + length).joinToString(":")
        }
    }
}
