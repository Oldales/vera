package front

import com.notdxbi.dxbi.tv.playback.SyncLine

/**
 * What is said in a subtitle file (SRT, WebVTT, ASS or SSA), with when it starts and ends. On Android the player's own reader
 * gives this; the iPhone's player (mpv) keeps its lines to itself. Empty for a file that isn't one of these.
 */
internal object SyncText {
    fun read(file: ByteArray): List<SyncLine> {
        val rows = text(file).replace("\r\n", "\n").replace('\r', '\n').split('\n')
        val lines = if (rows.any { it.trim().equals("[Events]", ignoreCase = true) }) styled(rows) else plain(rows)
        // (one shown in parts, as where a sign comes and goes over it, is one line)
        val out = ArrayList<SyncLine>(lines.size)
        val last = HashMap<String, Int>()
        for (line in lines.sortedBy { it.from }) {
            val before = last[line.text]
            if (before != null && out[before].to >= line.from - 0.001) {
                out[before] = SyncLine(out[before].from, maxOf(out[before].to, line.to), line.text)
            } else {
                last[line.text] = out.size
                out += line
            }
        }
        return out
    }

    private fun plain(rows: List<String>): List<SyncLine> {
        val out = ArrayList<SyncLine>()
        var i = 0
        while (i < rows.size) {
            val (from, to) = times(rows[i++]) ?: continue
            val words = ArrayList<String>()
            // (some files have an empty row in the middle of a line, others none between two: only the next time ends it)
            while (i < rows.size && "-->" !in rows[i]) words += rows[i++]
            if (i < rows.size) {
                while (words.isNotEmpty() && words.last().isBlank()) words.removeAt(words.lastIndex)
                // (its number, or a WebVTT line's name)
                if (words.size > 1 && (words.last().trim().all { it.isDigit() } || words[words.size - 2].isBlank())) words.removeAt(words.lastIndex)
            }
            said(from, to, words.joinToString("\n"))?.let { out += it }
        }
        return out
    }

    private fun styled(rows: List<String>): List<SyncLine> {
        // (as good as every file has them in this order)
        var fields = listOf("layer", "start", "end", "style", "name", "marginl", "marginr", "marginv", "effect", "text")
        var events = false
        val out = ArrayList<SyncLine>()
        for (row in rows) {
            if (row.startsWith("[")) events = row.trim().equals("[Events]", ignoreCase = true)
            if (!events) continue
            if (row.startsWith("Format:")) {
                fields = row.substringAfter(':').split(',').map { it.trim().lowercase() }
                continue
            }
            if (!row.startsWith("Dialogue:")) continue
            val parts = row.substringAfter(':').split(',', limit = fields.size)
            if (parts.size < fields.size) continue
            val from = seconds(parts.getOrElse(fields.indexOf("start")) { "" }) ?: continue
            val to = seconds(parts.getOrElse(fields.indexOf("end")) { "" }) ?: continue
            said(from, to, parts.last().replace("\\N", "\n").replace("\\n", "\n").replace("\\h", " "))?.let { out += it }
        }
        return out
    }

    /** Null for a sign or a drawing: that isn't said */
    private fun said(from: Double, to: Double, raw: String): SyncLine? {
        if (to <= from || SIGN.containsMatchIn(raw)) return null
        val words = TAG.replace(raw, "").trim()
        return if (words.isEmpty()) null else SyncLine(from, to, words)
    }

    private fun times(row: String): Pair<Double, Double>? {
        if ("-->" !in row) return null
        val from = seconds(row.substringBefore("-->")) ?: return null
        val to = seconds(row.substringAfter("-->").trim().substringBefore(' ')) ?: return null
        return from to to
    }

    /** "01:02:03,456", "02:03.4", "1:02:03.45" */
    private fun seconds(text: String): Double? {
        val parts = text.trim().replace(',', '.').split(':')
        if (parts.size !in 2..3) return null
        var sum = 0.0
        for (part in parts) {
            val value = part.trim().toDoubleOrNull()?.takeIf { it >= 0 } ?: return null
            sum = sum * 60 + value
        }
        return sum
    }

    /** A file in an older alphabet still has its times, and letters where its words are, whichever they are */
    private fun text(file: ByteArray): String {
        fun starts(vararg mark: Int) = file.size >= mark.size && mark.indices.all { file[it].toInt() and 0xff == mark[it] }
        fun wide(low: Int) = CharArray(file.size / 2 - 1) { i ->
            val at = 2 + 2 * i
            ((file[at + low].toInt() and 0xff) or (file[at + 1 - low].toInt() and 0xff shl 8)).toChar()
        }.concatToString()
        return when {
            starts(0xEF, 0xBB, 0xBF) -> file.decodeToString(3, file.size)
            starts(0xFF, 0xFE) -> wide(0)
            starts(0xFE, 0xFF) -> wide(1)
            else -> try {
                file.decodeToString(throwOnInvalidSequence = true)
            } catch (_: CharacterCodingException) {
                CharArray(file.size) { (file[it].toInt() and 0xff).toChar() }.concatToString()
            }
        }
    }

    /** At a place of its own, or drawn */
    private val SIGN = Regex("""\\(pos|move)\(|\\p[1-9]""")
    private val TAG = Regex("""<[^>]*>|\{[^}]*\}""")
}
