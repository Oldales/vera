package com.notdxbi.dxbi.tv.playback

import java.util.TreeMap
import kotlin.math.abs

/** How the borrowed sound that plays goes with the video, for the *Timing* row. [NONE]: nothing was compared (a TV). */
enum class BorrowSync { NONE, SYNCING, SYNCED, FAILED }

/**
 * What the three places of [BorrowFitRules.check] couldn't tell, more of them may (`BorrowSyncSpec.lean`, section 6). The video goes on
 * with its own sound meanwhile. A shift only counts once a second place has it too, and it has to be found near the start, in the
 * middle and near the end: an opening that two episodes share isn't enough, however often it's heard. [found]: what was found
 * so far, by place. One thread at a time.
 */
class BorrowListen(private val videoMs: Long, private val pieceMs: Long, private val both: Boolean, found: Map<Long, Long> = emptyMap()) {
    private val hits = TreeMap(found)
    private val asked = found.keys.toHashSet()
    private var round = 0
    private var deaf = false
    /** Places looked at since it began, or since [again] */
    @Volatile var looked = 0
        private set

    /** Where something was found so far */
    @Synchronized fun found(): Map<Long, Long> = TreeMap(hits)

    private fun third(place: Long) = third(place, videoMs)
    private fun near(a: Long, b: Long) = abs(a - b) <= BorrowFitRules.SAME_MS

    /** `counted` in the proof, with [k] thousandths of another speed taken off */
    private fun counted(k: Int = 0): Map<Long, Long> {
        val flat = hits.mapValues { (place, off) -> off - k * place / 1000 }
        return flat.filter { (place, off) -> flat.any { it.key != place && near(it.value, off) } }
    }

    private fun covers(of: Map<Long, Long>) = of.keys.mapTo(HashSet(), ::third).size == 3
    private fun alike(of: Map<Long, Long>) = of.values.max() - of.values.min() <= BorrowFitRules.SAME_MS

    /** null: more places have to be looked at */
    @Synchronized fun verdict(free: Boolean): BorrowFit? {
        val sure = counted()
        if (covers(sure)) return if (alike(sure)) BorrowFit.Fits(sure.values.sorted()[sure.size / 2]) else BorrowFit.Moves
        for (k in SPEEDS) counted(k).let { if (it.size >= SPEED_PLACES && covers(it) && alike(it)) return BorrowFit.Moves }
        if (looked < (if (free) MOST_PLACES else MOST_COUNTED) && next() != null) return null
        // (nothing alike anywhere, in a language both have, and there was sound everywhere)
        return if (both && !deaf && hits.isEmpty()) BorrowFit.Another else BorrowFit.Unsure(guess())
    }

    /** What it's played by when the viewer doesn't want to wait */
    @Synchronized fun guess(): Long? = (counted().values.ifEmpty { hits.values }).sorted().let { it.getOrNull((it.size - 1) / 2) }

    /** What was found, as [BorrowPieces] begins with it */
    @Synchronized fun places(fit: BorrowFit): Map<Long, Long> = when (fit) {
        is BorrowFit.Fits -> counted().mapValues { fit.offMs }
        else -> SPEEDS.firstOrNull { k -> counted(k).let { it.size >= SPEED_PLACES && covers(it) && alike(it) } }?.takeIf { !covers(counted()) }
            ?.let { k -> hits.filterKeys(counted(k)::containsKey) } ?: counted()
    }

    /** Where to look next: in the part of the video that least is known of */
    private fun next(): Long? {
        val sure = counted().keys.groupingBy(::third).eachCount()
        return (0..2).sortedBy { sure[it] ?: 0 }.let { parts ->
            (0 until PLACES[0].size).firstNotNullOfOrNull { n -> parts.firstNotNullOfOrNull { part -> placeOf(part, n)?.takeIf { p -> asked.none { abs(it - p) < pieceMs + 1_000 } } } }
        }
    }

    private fun placeOf(part: Int, n: Int): Long? =
        ((videoMs * PLACES[part][n]).toLong() + round * AGAIN_ON_MS).takeIf { it >= 1_000 && it + pieceMs <= videoMs - 1_000 && third(it) == part }

    /** One more place. false: it was cut short, and that place is still to be looked at. Throws what reading throws. */
    fun step(ask: BorrowAsk, stop: () -> Boolean): Boolean {
        // (locked only where it reads or changes what's known: a look can take seconds, and the main thread asks for the [verdict] meanwhile)
        val (place, sure, around) = synchronized(this) {
            val next = next() ?: return false
            Triple(next, counted().keys.any { third(it) == third(next) }, guess())
        }
        var look = if (around != null) ask.look(place, pieceMs, BorrowFitRules.NARROW_MS, around) else null
        // (what was found in one place alone can have been chance, and a copy that was cut has another shift in this part)
        if (look?.offMs == null && !sure && !stop()) look = ask.look(place, pieceMs, BorrowFitRules.WIDE_MS, 0)
        synchronized(this) {
            if (stop()) return false
            asked += place
            looked++
            if (look?.heard == false) deaf = true
            look?.offMs?.let { hits[place] = it }
        }
        return true
    }

    /** The viewer wants it tried once more: at other places */
    @Synchronized fun again() {
        round++
        looked = 0
    }

    companion object {
        fun third(place: Long, videoMs: Long) = (place * 3 / videoMs.coerceAtLeast(1)).toInt().coerceIn(0, 2)

        /** Whether a copy is in pieces takes dozens of looks to find out, and nothing else is found meanwhile. So it's only asked once two places disagree, or when
         *  listening [ended] without an answer. [tried]: it was, for this copy. (`asksPieces` in the proof) */
        fun asksPieces(found: Map<Long, Long>, tried: Boolean, ended: Boolean): Boolean =
            !tried && found.isNotEmpty() && (found.values.max() - found.values.min() > BorrowFitRules.SAME_MS || ended)

        /** Whether a shift found at [place] before goes with what listening came to, [found]: no further than what's found on either side of it. Near to one that was
         *  found somewhere else isn't enough, as at another speed each place has its own. */
        fun goesWith(found: Map<Long, Long>, place: Long, off: Long): Boolean {
            val sides = listOfNotNull(found.keys.filter { it <= place }.maxOrNull(), found.keys.filter { it >= place }.minOrNull()).map(found::getValue)
            return sides.isNotEmpty() && off >= sides.min() - BorrowFitRules.SAME_MS && off <= sides.max() + BorrowFitRules.SAME_MS
        }

        /** Which copy *Play anyway* is for: one that was found to be something else isn't offered, whichever was first, and one that's cut only
         *  when there's no other (`offers` in the proof) */
        fun offers(fits: List<BorrowFit?>): Int? =
            (fits.indexOfFirst { it !== BorrowFit.Another && it !== BorrowFit.Moves }.takeIf { it >= 0 } ?: fits.indexOf(BorrowFit.Moves)).takeIf { it >= 0 }

        /** How many places at the most, and on data that's counted */
        const val MOST_PLACES = 15
        const val MOST_COUNTED = 5
        private const val AGAIN_ON_MS = 35_000L
        private const val SPEED_PLACES = 4
        private val SPEEDS = intArrayOf(1, -1)
        /** Of each third of the video, away from the very beginning and the credits as far as it goes */
        private val PLACES = arrayOf(
            doubleArrayOf(.20, .30, .15, .26, .07),
            doubleArrayOf(.42, .58, .46, .62, .38),
            doubleArrayOf(.75, .90, .70, .80, .94),
        )
    }
}
