package com.notdxbi.dxbi.tv.playback

import java.util.TreeMap
import kotlin.math.abs
import kotlin.math.max

/** Compares a place of the video with a copy. Throws what reading throws. Times in milliseconds, [BorrowFitRules.Look.offMs] is the copy's minus the video's. */
interface BorrowAsk {
    /** [longMs] of the video from [placeMs] on, looked for [reachMs] either way around where it is [aroundMs] later */
    fun look(placeMs: Long, longMs: Long, reachMs: Long, aroundMs: Long): BorrowFitRules.Look
    /** Between two places of the video the copy goes from [leftMs] later to [rightMs]: where, as the sound itself says, or from where to
     *  where that can be. null: it doesn't say. */
    fun cut(fromMs: Long, toMs: Long, leftMs: Long, rightMs: Long): LongRange?
}

/**
 * How a copy that was cut differently, or runs a thousandth faster or slower, goes with the video (`BorrowPiecesSpec.lean`, sections 2
 * to 4). It knows places with the shift there, and finds out what's between them with as few looks as it can, around where the viewer
 * is first ([step]). What isn't known isn't guessed: the video's own sound is heard there. A prototype on 17 real copies and some 200
 * made-up cuts set the numbers (`tv/README.md`): don't tune them on one.
 */
class BorrowPieces(
    private val videoMs: Long, private val pieceMs: Long, found: Map<Long, Long> = emptyMap(), fits: Boolean = false,
    /** Listening found these, and they can all be in one part of the video: an opening that two episodes share (`one_part_is_never_pieces`) */
    private val wary: Boolean = false,
) {
    private sealed interface Between {
        data object Same : Between
        data object Unknown : Between
        /** The copy goes over to the next shift at [atMs] of the video, or after that and by [tillMs] */
        data class Cut(val atMs: Long, val tillMs: Long) : Between
    }

    /** Places in the video, with the shift there, [slope] taken off */
    private val at = TreeMap(found)
    private val between = HashMap<Pair<Long, Long>, Between>()
    private val ends = booleanArrayOf(false, false)
    /** How many thousandths longer the copy takes */
    var slope = 0
        private set
    /** It's known which kind it is ([fits]: from the start): [step] goes on from here */
    @Volatile var begun = fits
        private set
    /** How often it looked */
    var looks = 0
        private set

    private fun lean(place: Long) = slope * place / 1000
    private fun near(a: Long, b: Long) = abs(a - b) <= NEAR_MS

    private fun BorrowAsk.at(place: Long, reach: Long, around: Long): Long? {
        if (place < EDGE_MS || place + pieceMs > videoMs - EDGE_MS) return null
        looks++
        return look(place, pieceMs, minOf(reach, BorrowFitRules.WIDE_MS), around + lean(place)).offMs?.minus(lean(place))
    }

    /** A shift nobody found before counts when a second place close by has it too (`takes` in the proof) */
    private fun BorrowAsk.take(place: Long, off: Long, after: Long = Long.MIN_VALUE, before: Long = Long.MAX_VALUE): Boolean {
        if (at.any { it.key != place && near(it.value, off) }) { at[place] = off; return true }
        for (on in longArrayOf(pieceMs + 1000, -pieceMs - 1000, 2 * pieceMs + 2000, -2 * pieceMs - 2000)) {
            val second = place + on
            if (second <= after || second >= before) continue
            val there = at(second, BorrowFitRules.NARROW_MS, off) ?: continue
            if (!near(there, off)) continue
            at[place] = off
            at[second] = there
            return true
        }
        return false
    }

    /** The places of [BorrowFitRules.check] didn't have one shift. Whether that's another speed, or pieces; false: it can't be told. */
    fun start(ask: BorrowAsk): Boolean = try { kind(ask).also { begun = it } } finally { view = seen() }

    private fun kind(ask: BorrowAsk): Boolean = with(ask) {
        for (share in BorrowFitRules.PLACES) {
            val place = (videoMs * share).toLong()
            if (at.keys.any { abs(it - place) <= BorrowFitRules.ON_MS + 5000 }) continue
            val around = at.minByOrNull { abs(it.key - place) }?.value ?: 0
            for ((on, reach, by) in listOf(
                Triple(0L, BorrowFitRules.NARROW_MS, around), Triple(BorrowFitRules.ON_MS, BorrowFitRules.NARROW_MS, around),
                Triple(0L, BorrowFitRules.WIDE_MS, 0L), Triple(BorrowFitRules.ON_MS, BorrowFitRules.WIDE_MS, 0L),
            )) {
                at[place + on] = at(place + on, reach, by) ?: continue
                break
            }
        }
        if (at.size < 3 || !covers()) return false
        if (level(at.values)) return true
        for (k in SLOPES) if (leans(k)) return true
        // (each of them alone could be anything)
        for ((place, off) in at.toList()) if (at.none { it.key != place && near(it.value, off) }) {
            at.remove(place)
            take(place, off)
        }
        at.size >= 2 && covers()
    }

    /** Found near the start, in the middle and near the end, as [BorrowListen] asks for. [BorrowFitRules.check] looks in each of them to begin with. */
    private fun covers() = !wary || at.keys.mapTo(HashSet()) { BorrowListen.third(it, videoMs) }.size == 3

    private fun level(of: Collection<Long>) = of.max() - of.min() <= NEAR_MS

    private fun BorrowAsk.leans(k: Int): Boolean {
        val flat = at.mapValues { (place, off) -> off - k * place / 1000 }
        if (!level(flat.values)) return false
        val had = TreeMap(at)
        var sure = false
        try {
            at.clear(); at += flat; slope = k
            val around = flat.values.sorted()[flat.size / 2]
            for (share in doubleArrayOf(.3, .7)) {
                val place = (videoMs * share).toLong()
                for (on in longArrayOf(0, BorrowFitRules.ON_MS)) {
                    at[place + on] = at(place + on, BorrowFitRules.NARROW_MS, around) ?: continue
                    break
                }
            }
            // (`slope_needs_four`)
            sure = at.size >= SLOPE_PLACES && level(at.values)
        } finally {
            // (a look can be cut short: another try must not take the levelled places for what was found)
            if (!sure) { at.clear(); at += had; slope = 0 }
        }
        return sure
    }

    /** What's known, for other threads: whoever looks on changes the rest meanwhile */
    private class View(val map: BorrowMap, val saved: String, val open: List<Pair<Long, Long>>, val places: Map<Long, Long>)
    @Volatile private var view = seen()

    private fun seen(): View {
        val open = ArrayList<Pair<Long, Long>>()
        if (at.isNotEmpty() && looks < MOST_LOOKS) {
            if (!ends[0]) open += 0L to at.firstKey()
            for ((a, b) in at.keys.zipWithNext()) if (between[a to b] == null) open += a to b
            if (!ends[1]) open += at.lastKey() + pieceMs to videoMs
        }
        return View(made(), written(), open, TreeMap(at))
    }

    /** Whether [step] has something to do there */
    fun asks(fromMs: Long, tillMs: Long): Boolean = view.open.any { (a, b) -> b > fromMs && a < tillMs }
    /** As far as it's known now. Before anything between two places was looked at only the places themselves are. */
    val map: BorrowMap get() = view.map
    fun save(): String = view.saved
    /** Where something was found so far: for another try, when this one was cut short before it had [begun] */
    val places: Map<Long, Long> get() = view.places

    /** One more thing found out about the video from [fromMs] to [tillMs], the first of it first; false: there's nothing left to find out there */
    fun step(ask: BorrowAsk, fromMs: Long, tillMs: Long): Boolean = try { looked(ask, fromMs, tillMs) } finally { view = seen() }

    private fun looked(ask: BorrowAsk, fromMs: Long, tillMs: Long): Boolean = with(ask) {
        if (at.isEmpty() || looks >= MOST_LOOKS) return false
        val first = at.firstKey()
        val last = at.lastKey()
        if (!ends[0] && fromMs < first) { end(first, longArrayOf(6_000, 20_000, 40_000)) { it < first - pieceMs }; ends[0] = true; return true }
        for ((a, b) in at.keys.zipWithNext()) {
            if (b <= fromMs || a >= tillMs || between[a to b] != null) continue
            fill(a, b)
            return true
        }
        if (!ends[1] && tillMs > last + pieceMs) {
            end(last, longArrayOf(8_000, 30_000, 60_000, 120_000).map { videoMs - pieceMs - it }.toLongArray()) { it > last + pieceMs }
            ends[1] = true
            return true
        }
        false
    }

    /** Close to the beginning or the end: what's cut off or put in there is often before the first place, or after the last one */
    private fun BorrowAsk.end(known: Long, places: LongArray, further: (Long) -> Boolean) {
        val around = at.getValue(known)
        for (reach in longArrayOf(BorrowFitRules.NARROW_MS, BorrowFitRules.WIDE_MS)) for (place in places) {
            if (abs(place - known) <= END_MS || !further(place)) continue
            val off = at(place, reach, around) ?: continue
            if (take(place, off)) return
        }
    }

    private fun BorrowAsk.fill(a: Long, b: Long) {
        val left = at.getValue(a)
        val right = at.getValue(b)
        val around = (left + right) / 2
        fun looked(place: Long, reach: Long): Boolean {
            if (place <= a + pieceMs / 2 || place >= b - pieceMs / 2) return false
            val off = at(place, reach, around) ?: return false
            return take(place, off, a, b)
        }
        if (near(left, right)) {
            val middle = (a + b) / 2
            // (what's put in and taken out again further on, or a little of it)
            if (b - a > EVERY_MS && (looked(middle, BorrowFitRules.NARROW_MS) || looked(middle + pieceMs + 3000, BorrowFitRules.NARROW_MS) || looked(middle, BorrowFitRules.WIDE_MS))) return
            between[a to b] = Between.Same
            return
        }
        val open = b - a - pieceMs
        if (open > FINE_MS) {
            val middle = a + open / 2
            val reach = abs(left - right) / 2 + BorrowFitRules.NARROW_MS
            for (on in longArrayOf(0, -pieceMs, pieceMs, -open / 5, open / 5)) if (looked(middle + on, reach)) return
            if (looked(middle, BorrowFitRules.WIDE_MS) || looked(middle - open / 3, reach) || looked(middle + open / 3, reach)) return
        }
        val cut = if (open > FINE_MS + CUT_MS) null else { looks++; cut(a, b + pieceMs, left + lean(a), right + lean(a)) }
        between[a to b] = if (cut == null) Between.Unknown else Between.Cut(cut.first, cut.last)
    }

    private fun made(): BorrowMap {
        if (at.isEmpty()) return BorrowMap.NONE
        val num = 1000 + slope
        fun later(off: Long) = -off * 1000 * 1000 / num
        val made = ArrayList<BorrowMap.Piece>()
        var from = -BorrowMap.FAR
        for ((a, b) in at.keys.zipWithNext()) {
            val left = at.getValue(a)
            val right = at.getValue(b)
            val what = between[a to b]
            if (near(left, right)) continue
            // (`heard` and `cut_in_order` in the proof)
            val to = (if (what is Between.Cut) what.atMs else a + pieceMs) * 1000
            made += BorrowMap.Piece(from, to, later(left))
            from = if (what is Between.Cut) (what.tillMs + max(0, left - right)) * 1000 else b * 1000
        }
        made += BorrowMap.Piece(from, BorrowMap.FAR, later(at.lastEntry().value))
        return BorrowMap.of(made, num, 1000)
    }

    private fun written(): String = listOf(
        pieceMs.toString(), slope.toString(), ends.joinToString("") { if (it) "1" else "0" },
        at.entries.joinToString(",") { "${it.key}=${it.value}" },
        between.entries.filter { (k, _) -> k.second == at.higherKey(k.first) }.joinToString(",") { (k, v) ->
            "${k.first}:" + when (v) { Between.Same -> "s"; Between.Unknown -> "u"; is Between.Cut -> "${v.atMs}-${v.tillMs}" }
        },
    ).joinToString(";")

    companion object {
        /** Shifts this close are the same one */
        const val NEAR_MS = 60L
        /** One place this often */
        const val EVERY_MS = 300_000L
        /** Closer together than this the sound itself says where it is */
        const val FINE_MS = 8_000L
        const val CUT_MS = 60_000L
        private const val END_MS = 60_000L
        private const val EDGE_MS = 1_000L
        private const val SLOPE_PLACES = 4
        const val MOST_LOOKS = 150
        /** 24 pictures a second against 23.976, either way */
        private val SLOPES = intArrayOf(1, -1)

        fun restore(videoMs: Long, saved: String): BorrowPieces? = runCatching {
            val (piece, slope, ends, places, between) = saved.split(";").also { require(it.size == 5) }
            BorrowPieces(videoMs, piece.toLong().also { require(it == BorrowFitRules.BOTH_MS || it == BorrowFitRules.DUB_MS) }, places.split(",").associate { p -> p.split("=").let { (a, b) -> a.toLong() to b.toLong() } }).also { made ->
                made.begun = true
                made.slope = slope.toInt().also { require(abs(it) <= 1) }
                for (i in 0..1) made.ends[i] = ends[i] == '1'
                for (b in between.split(",").filter { it.isNotEmpty() }) {
                    val (a, what) = b.split(":")
                    val next = made.at.higherKey(a.toLong()) ?: continue
                    require(made.at.containsKey(a.toLong()))
                    made.between[a.toLong() to next] = when (what) { "s" -> Between.Same; "u" -> Between.Unknown; else -> what.split("-").let { (at, till) -> Between.Cut(at.toLong(), till.toLong()).also { require(it.atMs <= it.tillMs) } } }
                }
                require(made.at.all { (place, off) -> place in 0..videoMs && abs(off) <= FARTHEST_MS })
                made.view = made.seen()
            }
        }.getOrNull()

        private const val FARTHEST_MS = 150_000L
    }
}
