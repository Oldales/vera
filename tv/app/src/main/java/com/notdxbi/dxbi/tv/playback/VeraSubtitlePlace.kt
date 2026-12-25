package com.notdxbi.dxbi.tv.playback

/**
 * Vera: where a block of dialogue goes when it would land on a sign. The sign stays, the dialogue moves to the nearest
 * free place away from its edge, and stays there while its line shows. Pure numbers, no Android.
 *
 * Heights are pixels from the block's own edge into the picture (up from the bottom, or down from the top), so one rule
 * does both. Rules and proofs: `vera/proofs/SubtitleSignSpec.lean`.
 */
object VeraSubtitlePlace {
    /** The part of the height a sign takes */
    data class Sign(val lo: Int, val hi: Int)

    private fun hits(height: Int, gap: Int, y: Int, s: Sign) = y < s.hi + gap && s.lo < y + height + gap

    fun clear(height: Int, gap: Int, y: Int, signs: List<Sign>) = signs.none { hits(height, gap, y, it) }

    /** Past the first sign in the way, then past the next one, until none is */
    private fun climb(height: Int, gap: Int, signs: List<Sign>, from: Int): Int {
        val left = signs.toMutableList()
        var y = from
        while (true) {
            val i = left.indexOfFirst { hits(height, gap, y, it) }
            if (i < 0) return y
            y = left.removeAt(i).hi + gap
        }
    }

    /**
     * @param prev where the block is now, while one of its lines still shows (null: it's new)
     * @param base its edge, where it goes with nothing in its way
     * @param room the picture's height
     */
    fun place(prev: Int?, base: Int, height: Int, gap: Int, room: Int, signs: List<Sign>): Int {
        if (prev != null && base <= prev && prev + height <= room && clear(height, gap, prev, signs)) return prev
        val y = climb(height, gap, signs, base)
        return if (y + height <= room) y else base
    }
}
