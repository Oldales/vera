package com.notdxbi.dxbi.tv.playback

import android.text.SpannableStringBuilder
import android.text.Spanned
import androidx.annotation.OptIn
import androidx.media3.common.text.Cue
import androidx.media3.common.text.CueGroup
import androidx.media3.common.util.UnstableApi

/**
 * Vera: Media3 draws every subtitle line on its own and never moves one out of the way, so two people talking at once
 * were written over each other. Lines on the same spot become one block, a row each, which also holds when a line wraps.
 * A line keeps its row until it ends, so the rows are remembered from one moment to the next: one of these per player.
 * The same words on the same spot (a sign's glow and shadow come as copies of it) take one row.
 *
 * An empty row is as high as its line was, also when that had wrapped: [rowsOf] says how many lines of the picture some
 * words take.
 *
 * Rules and proofs: `vera/proofs/SubtitleStackSpec.lean`.
 */
@OptIn(UnstableApi::class)
class VeraSubtitleStack(private val rowsOf: (String) -> Int = ::rowsInFile) {
    companion object {
        /** The lines some words were written on, when it isn't known how they wrap */
        fun rowsInFile(text: String) = text.count { it == '\n' } + 1
    }

    private data class Spot(
        val position: Float,
        val positionAnchor: Int,
        val line: Float,
        val lineType: Int,
        val lineAnchor: Int,
        val verticalType: Int,
    )

    /** [showing]: false once the line has ended, while one further out still shows */
    private data class Row(val text: String, val showing: Boolean)

    /** Each spot's rows, nearest its edge first */
    private var rows = emptyMap<Spot, List<Row>>()

    fun stack(group: CueGroup): CueGroup {
        val stacked = stack(group.cues)
        return if (stacked === group.cues) group else CueGroup(stacked, group.presentationTimeUs)
    }

    /** What shows from now on; the same list when every line is alone on its spot, on its first row */
    fun stack(cues: List<Cue>): List<Cue> {
        if (cues.isEmpty()) {
            rows = emptyMap()
            return cues
        }
        // (a picture has no words to join: it's a block of its own. Of copies the last is drawn: it was on top)
        val blocks = LinkedHashMap<Any, LinkedHashMap<String, Cue>>()
        for (cue in cues) {
            blocks.getOrPut(if (cue.text == null) Any() else spotOf(cue)) { LinkedHashMap(2) }[cue.text.toString()] = cue
        }
        val next = HashMap<Spot, List<Row>>()
        var joined = blocks.size != cues.size
        val out = blocks.map { (spot, lines) ->
            if (spot !is Spot) return@map lines.values.first()
            val placed = step(rows[spot].orEmpty(), lines.keys)
            next[spot] = placed
            if (placed.size == 1) lines.values.first() else join(placed, lines).also { joined = true }
        }
        rows = next
        return if (joined) out else cues
    }

    /** A line that still shows keeps its row; a new one takes the nearest empty row, else one more */
    private fun step(before: List<Row>, now: Set<String>): List<Row> {
        val after = before.mapTo(ArrayList()) { it.copy(showing = it.showing && it.text in now) }
        for (text in now) {
            if (after.any { it.showing && it.text == text }) continue
            val empty = after.indexOfFirst { !it.showing }
            if (empty < 0) after += Row(text, true) else after[empty] = Row(text, true)
        }
        while (after.isNotEmpty() && !after.last().showing) after.removeAt(after.lastIndex)
        return after
    }

    private fun spotOf(cue: Cue) =
        Spot(cue.position, cue.positionAnchor, cue.line, cue.lineType, cue.lineAnchor, cue.verticalType)

    /** Whether a block grows up from the bottom: its first row is then the lowest */
    private fun growsUp(cue: Cue) = cue.line == Cue.DIMEN_UNSET || cue.lineAnchor == Cue.ANCHOR_TYPE_END ||
        (cue.lineType == Cue.LINE_TYPE_NUMBER && cue.line < 0)

    private fun join(placed: List<Row>, lines: Map<String, Cue>): Cue {
        val first = lines.getValue(placed.first { it.showing }.text)
        val text: Appendable = if (lines.values.any { it.text is Spanned }) SpannableStringBuilder() else StringBuilder()
        (if (growsUp(first)) placed.asReversed() else placed).forEachIndexed { i, row ->
            if (i > 0) text.append('\n')
            if (row.showing) text.append(lines.getValue(row.text).text) else repeat(rowsOf(row.text) - 1) { text.append('\n') }
        }
        return first.buildUpon().setText(if (text is Spanned) text else text.toString()).build()
    }
}
