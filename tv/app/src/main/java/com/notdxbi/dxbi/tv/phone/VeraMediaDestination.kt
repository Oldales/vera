package com.notdxbi.dxbi.tv.phone

import java.net.URLDecoder
import java.text.Normalizer

/**
 * The player's own redirects can differ from the page's probe. Receives the encoded path only, never the
 * address, query or credentials. Shared by Android and iOS. [adultAllowed] is set by the page for a marked
 * title with this viewer opted in, never for the viewer's setting alone. See NativeDestinationSpec.lean.
 */
class VeraMediaDestination(title: String, private val adultAllowed: Boolean) {
    private val own = words(title)
    private val vr = vrTitle.containsMatchIn(title.lowercase())

    fun permits(encodedPath: String): Boolean {
        val path = decode(decode(encodedPath)).lowercase().replace(invisible, "")
        if (!vr && path.split('/', '\\').any { vrStream.containsMatchIn(it) }) return false
        val parts = path.replace('\\', '/').split('/').filter { it.isNotEmpty() }
        return adultAllowed || parts.withIndex().all { (index, part) ->
            val checked = if (index < parts.lastIndex && mixed.matches(part) && !release.containsMatchIn(part)) {
                token.replace(part) { hit ->
                    if (part.take(hit.range.first).any { it in 'a'..'z' }) hit.groupValues[1] + " " else hit.value
                }
            } else part
            marker.findAll(words(checked)).all { " " + it.groupValues[1] + " " in own }
        }
    }

    companion object {
        // Vocabulary pinned to vera/picker/normalize.js in the JS parity test.
        private const val vocabulary = "xxx|porn|porno|pornography|pornographic|pornographie|pornografia|pornstar|pornstars|pornhub|xvideos|xhamster|xnxx|redtube|youporn|spankbang|onlyfans|chaturbate|camgirl|brazzers|bangbros|naughtyamerica|realitykings|evilangel|blackedraw|vrinasia|wankzvr|badoinkvr|czechvr|sexlikereal|vrporn|pornvr|vrxxx|xxxvr|vrbangers|realjamvr|povr|javhd|caribbeancom|1pondo|hentai|nsfw|gets banged|getting banged|banged by|banged on|fucked|blowjob|handjob|footjob|creampie|cumshot|gangbang|bukkake|deepthroat|milf|stepmom|stepsis|stepsister|threesome|foursome|cuckold|pawg|dildo|pussy|cunt"
        private const val quality = "[48]k|uhd|fhd|hdtv|hdr10|hdr|hd|webdl|webrip|web|bluray|bdrip|dvdrip|remux|x26[45]|hevc|(?:8|10|12)bit"
        private val marker = Regex("""(?:^|[^a-z0-9]|\d[pi]?|$quality)($vocabulary)(?=[^a-z]|$quality|$)""")
        private val vrStream = Regex("""(?:^|[\s._\-\[(])(?:(?:lr|rl|tb|sbs|dh)[ ._-]?180°?|ou[._-]?180°?|180°?[ ._-]?(?:lr|rl|tb|sbs|dh)|180°?[._-]?ou|fisheye(?:190|200)|mkx200|vr[ ._-]?(?:180|360)°?)(?=$|[\s._\-\])]|(?:\d{3,4}[pi]|[48]k)\b)""")
        private val vrTitle = Regex("""(?:^|[\s._\-\[(])(?:vr[ ._-]?(?:180|360)°?|virtual reality)(?=$|[\s._\-\])])""")
        private val splitMarker = Regex("""\b(?:only fans|sex like real|vr in asia|x x x|p o r n|x videos|x hamster)(?=[^a-z]|$)""")
        private val invisible = Regex("[\u200B-\u200D\u2060\uFEFF]")
        private val release = Regex("""(?:$quality|[0-9]{4}|[0-9]{3}[pi])""")
        private val mixed = Regex("""^[a-z0-9]+$""")
        private val token = Regex("""([0-9])(?:$vocabulary)(?=[0-9])""")
        private val escapes = Regex("(?:%[0-9a-fA-F]{2})+")
        private val marks = Regex("""[\p{M}'’‘]+""")
        private val separator = Regex("[^a-z0-9]+")

        private fun decode(path: String): String = Normalizer.normalize(
            escapes.replace(path) { URLDecoder.decode(it.value, "UTF-8") }, Normalizer.Form.NFKC,
        )

        private fun words(value: String): String {
            val folded = Normalizer.normalize(value.lowercase().replace(invisible, ""), Normalizer.Form.NFKD).replace(marks, "")
            return splitMarker.replace(" " + folded.replace(separator, " ") + " ") { it.value.replace(" ", "") }
        }
    }
}
