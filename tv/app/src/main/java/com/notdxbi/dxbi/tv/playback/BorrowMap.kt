package com.notdxbi.dxbi.tv.playback

/**
 * Which place of a copy is heard at which place of the video (`BorrowPiecesSpec.lean`, section 1): in pieces with one shift each, where
 * the copy was cut differently, and [num] of its time in [den] of the video's, where it runs at another speed. Between two pieces it
 * has nothing for the video, or that isn't known. Times in microseconds, without what the viewer moved it by.
 */
class BorrowMap private constructor(private val pieces: List<Piece>, val num: Int, val den: Int) {
    /** From [fromUs] up to [toUs] of the video the copy is heard [laterUs] later than its own time says (at the video's speed) */
    class Piece(val fromUs: Long, val toUs: Long, val laterUs: Long)

    /** One shift from beginning to end, and nothing else */
    val simple: Boolean get() = pieces.size == 1 && num == den && pieces[0].fromUs == -FAR && pieces[0].toUs == FAR

    private fun file(p: Piece, us: Long) = Math.floorDiv((us - p.laterUs) * num, den.toLong())
    private fun video(p: Piece, us: Long) = Math.floorDiv(us * den, num.toLong()) + p.laterUs

    fun known(us: Long): Boolean = pieces.any { us >= it.fromUs && us < it.toUs }

    /** The place in the copy. Where it has nothing, the one it goes on with. */
    fun toFile(us: Long): Long {
        for (p in pieces) if (us < p.toUs) return file(p, maxOf(us, p.fromUs))
        return file(pieces.last(), us)
    }

    fun laterAt(us: Long): Long = us - toFile(us)

    /** The piece this place in the copy is in; null: the video hasn't got it */
    fun piece(fileUs: Long): Piece? = pieces.firstOrNull { fileUs >= file(it, it.fromUs) && fileUs < file(it, it.toUs) }

    /** The first one that begins after this place in the copy */
    fun next(fileUs: Long): Piece? = pieces.firstOrNull { file(it, it.fromUs) > fileUs }

    fun toVideo(fileUs: Long): Long? = piece(fileUs)?.let { video(it, fileUs) }
    fun toVideo(of: Piece, fileUs: Long): Long = video(of, fileUs)
    fun fileFrom(of: Piece): Long = file(of, of.fromUs)
    fun fileTo(of: Piece): Long = file(of, of.toUs)

    /** From [fromUs] to [toUs] of the video it's all one piece */
    fun whole(fromUs: Long, toUs: Long): Boolean = pieces.any { fromUs >= it.fromUs && toUs < it.toUs }

    /** The same places in the copy from [fromUs] to [toUs] of the video */
    fun same(other: BorrowMap, fromUs: Long, toUs: Long): Boolean =
        other === this || num == other.num && den == other.den && cut(fromUs, toUs) == other.cut(fromUs, toUs)

    private fun cut(fromUs: Long, toUs: Long) = pieces.filter { it.fromUs < toUs && it.toUs > fromUs }
        .map { Triple(maxOf(it.fromUs, fromUs), minOf(it.toUs, toUs), it.laterUs) }

    companion object {
        /** Further than any video, and still small enough to be multiplied */
        const val FAR = 1L shl 50
        val NONE = shift(0)

        fun shift(laterUs: Long) = BorrowMap(listOf(Piece(-FAR, FAR, laterUs)), 1, 1)

        /** [of]: in the video's order. One that would begin with what the piece before it used of the copy begins later (`follow` in the proof). */
        fun of(of: List<Piece>, num: Int = 1, den: Int = 1): BorrowMap {
            val made = ArrayList<Piece>()
            for (p in of) {
                val last = made.lastOrNull()
                val from = if (last == null) p.fromUs else maxOf(p.fromUs, last.toUs, last.toUs - last.laterUs + p.laterUs)
                if (from < p.toUs) made += Piece(from, p.toUs, p.laterUs)
            }
            return if (made.isEmpty()) NONE else BorrowMap(made, num, den)
        }
    }
}
