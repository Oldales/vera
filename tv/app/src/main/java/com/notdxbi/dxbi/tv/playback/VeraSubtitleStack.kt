package com.notdxbi.dxbi.tv.playback

import android.text.SpannableStringBuilder
import android.text.Spanned
import androidx.annotation.OptIn
import androidx.media3.common.text.Cue
import androidx.media3.common.text.CueGroup
import androidx.media3.common.util.UnstableApi

/**
 * Vera: Media3 draws every subtitle line on its own and never moves one out of the way, so two people talking at once
 * were written over each other. Lines on the same spot become one block, one under the other, which also holds when a
 * line wraps. The same words on the same spot (a sign's glow and shadow come as copies of it) show once.
 *
 * Rules and proofs: `vera/proofs/SubtitleStackSpec.lean`.
 */
@OptIn(UnstableApi::class)
object VeraSubtitleStack {
    private data class Spot(
        val position: Float,
        val positionAnchor: Int,
        val line: Float,
        val lineType: Int,
        val lineAnchor: Int,
        val verticalType: Int,
    )

    fun stack(group: CueGroup): CueGroup {
        val stacked = stack(group.cues)
        return if (stacked === group.cues) group else CueGroup(stacked, group.presentationTimeUs)
    }

    /** [cues] oldest first, as Media3 lists them; the same list when no two share a spot */
    fun stack(cues: List<Cue>): List<Cue> {
        if (cues.size < 2) return cues
        // (a picture has no words to join: it's a block of its own)
        val blocks = LinkedHashMap<Any, MutableList<Cue>>()
        for (cue in cues) {
            val lines = blocks.getOrPut(if (cue.text == null) Any() else spotOf(cue)) { ArrayList(1) }
            if (lines.none { it.text.toString() == cue.text.toString() }) lines += cue
        }
        if (blocks.size == cues.size) return cues
        return blocks.values.map { if (it.size == 1) it[0] else join(it) }
    }

    private fun spotOf(cue: Cue) =
        Spot(cue.position, cue.positionAnchor, cue.line, cue.lineType, cue.lineAnchor, cue.verticalType)

    /** Whether more lines push the block up from the bottom: the oldest line then stays lowest, where it was */
    private fun growsUp(cue: Cue) = cue.line == Cue.DIMEN_UNSET || cue.lineAnchor == Cue.ANCHOR_TYPE_END ||
        (cue.lineType == Cue.LINE_TYPE_NUMBER && cue.line < 0)

    private fun join(lines: List<Cue>): Cue {
        val oldest = lines[0]
        val text: Appendable = if (lines.any { it.text is Spanned }) SpannableStringBuilder() else StringBuilder()
        (if (growsUp(oldest)) lines.asReversed() else lines).forEachIndexed { i, cue ->
            if (i > 0) text.append('\n')
            text.append(cue.text)
        }
        return oldest.buildUpon().setText(if (text is Spanned) text else text.toString()).build()
    }
}
