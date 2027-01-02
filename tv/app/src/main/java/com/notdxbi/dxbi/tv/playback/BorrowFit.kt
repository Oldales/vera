package com.notdxbi.dxbi.tv.playback

import java.io.IOException
import kotlin.math.abs

/** Whether a copy's sound goes with the video (`BorrowSyncSpec.lean`, section 5) */
sealed class BorrowFit {
    /** The copy has everything [offMs] later than the video */
    data class Fits(val offMs: Long) : BorrowFit()
    /** The right film, cut differently or at another speed: no one shift is right for all of it */
    object Moves : BorrowFit()
    /** Another episode or film */
    object Another : BorrowFit()
    /** It can't be told, so the viewer is asked. [guessMs]: where it was found in one place or two, else null. */
    data class Unsure(val guessMs: Long?) : BorrowFit()

    val knownNot: Boolean get() = this === Moves || this === Another

    /** How much later than its file says the copy's sound has to be heard */
    val laterUs: Long get() = -1000 * when (this) { is Fits -> offMs; is Unsure -> guessMs ?: 0; else -> 0 }
}

/** One file's sound, for a look at a few places of it. [track]: which of [BorrowFile.sounds]. */
class BorrowEnd(val file: BorrowFile, val track: Int, val bytes: BorrowBytes, val sequential: Boolean = false,
    /** What was heard of it, by place and length: the video is compared with one copy after another. One thread at a time. */
    val heard: HashMap<Pair<Long, Long>, FloatArray?> = HashMap(),
    /** Whether that many bytes may be read in one go ([BorrowFitRules.inOneGo]) */
    val inOneGo: (Long) -> Boolean = { true },
    /** It leaves the host this much of what may be asked of it ([BorrowPace]) */
    val leaves: Long = BorrowPace.RESERVE,
)

/** Compares a copy with the video before it's heard (the phone's `BorrowProver`). Off the main thread. */
interface BorrowProof {
    /** Whether this can hear such a track */
    fun hears(format: androidx.media3.common.Format): Boolean
    /** [both]: the two tracks are in one language. [hits]: the places where something was found. [found]: the first one, with how far off it is. Throws what reading throws. */
    fun check(film: BorrowEnd, copy: BorrowEnd, both: Boolean, stop: () -> Boolean, hits: MutableMap<Long, Long>, preview: BorrowPreview? = null, found: (Long) -> Unit): BorrowFit
    /** The same a place at a time, for [BorrowPieces] */
    fun ask(film: BorrowEnd, copy: BorrowEnd, stop: () -> Boolean): BorrowAsk
    /** Sound already loaded, in video time. Null waits for more samples, a miss ends the search. */
    suspend fun buffered(check: BorrowBufferCheck): BorrowFitRules.Look? = BorrowFitRules.Look(null)
}

/** Owned by one preview coroutine. Only the length still needed survives a wait for samples.
 *  Never carry a timing result or decoded sound across ticks. */
class BorrowBufferCheck(val track: BorrowTrack, val first: String?, val startMs: Long) {
    internal var needsContext = false

    fun at(first: String?, startMs: Long): BorrowBufferCheck =
        if (this.first == first && this.startMs == startMs) this else BorrowBufferCheck(track, first, startMs)
}

class BorrowWindowMs(val fromMs: Long, untilMs: Long) {
    /** The mixer can reach the fade before the player's clock. Once it does, don't fade back
     *  into a preview. Only the full verdict can then bring the dub back. */
    @Volatile var untilMs = untilMs
        private set
    @Volatile var fading = false
        private set

    /** Claim this buffer and its fade against the same end that [extend] checks. */
    @Synchronized
    fun framesLeft(first: Long, frames: Int, rate: Int, fade: Int): Long {
        val left = untilMs * rate / 1000 - first
        if (left < frames + fade) fading = true
        return left
    }

    fun canStart(nowMs: Long) = nowMs >= fromMs && untilMs - nowMs >= BorrowRules.READY_MARGIN_MS

    /** Only the very next stretch, measured against the original shift every time (BorrowSyncSpec section 8). */
    @Synchronized
    fun extend(startMs: Long, nowMs: Long, current: Boolean, residualMs: Long?): Boolean {
        if (fading || !current || startMs != untilMs || nowMs !in fromMs until untilMs || residualMs == null ||
            residualMs !in -BorrowFitRules.SAME_MS..BorrowFitRules.SAME_MS) return false
        untilMs = startMs + STEP_MS
        return true
    }

    companion object { const val STEP_MS = 5_000L }
}

/** Only a manual pick may be heard while the comparison continues. Never a saved verdict. */
class BorrowPreview(val atMs: Long, val room: () -> Boolean, val ready: (BorrowWindowMs, Long) -> Unit)

/**
 * Where a copy is compared with the video, and what that says. Three places far apart have to agree: two episodes share their
 * opening, and what's cut adds up in one direction, so with both ends alike there's no cut in between. The numbers are from 25
 * files of four shows (`tv/README.md`): don't tune them on one.
 */
object BorrowFitRules {
    /** A cheap look at each place, and one that finds a copy that's shifted */
    const val NARROW_MS = 2_000L
    const val WIDE_MS = 30_000L
    /** Less than this either way isn't worth a look */
    const val LEAST_MS = 500L
    /** Places closer together than this have the same shift */
    const val SAME_MS = 100L
    /** A place with nothing to go by is tried once more this much further on */
    const val ON_MS = 25_000L
    /** How much is compared at a place. In one language less is enough. */
    const val BOTH_MS = 5_000L
    const val DUB_MS = 15_000L
    val PLACES = doubleArrayOf(.10, .50, .85)

    /** What a piece may take of the line, picture and all, in one request. On data that's counted, and before the line was measured, less. */
    const val GO_MS = 4_000L
    const val GO_MOST = 64L shl 20
    const val GO_UNKNOWN = 16L shl 20
    const val GO_COUNTED = 4L shl 20

    /**
     * An MKV's sound lies between its pictures, and finding a few seconds of it alone took 48 requests; with its pictures it's one. The
     * host counts requests, so that's the way as long as the line carries it ([lineBps]; 0: not known).
     */
    fun inOneGo(free: Boolean, lineBps: Long, bytes: Long): Boolean = when {
        !free -> bytes <= GO_COUNTED
        lineBps <= 0 -> bytes <= GO_UNKNOWN
        else -> bytes <= GO_MOST && bytes * 8 <= lineBps / 1000 * GO_MS
    }

    fun pieceMs(both: Boolean) = if (both) BOTH_MS else DUB_MS

    /** What a look came to: [offMs] where it stood out, null where it didn't. [heard]: there was sound to compare. */
    class Look(val offMs: Long?, val heard: Boolean = true)

    /** [look]: at a place of the video, this far either way, around this shift. [hits]: where something was found, for [BorrowPieces]. */
    fun check(videoMs: Long, copyMs: Long, both: Boolean, hits: MutableMap<Long, Long> = HashMap(),
        preview: BorrowPreview? = null, nearby: ((Long, Long) -> Long?)? = null,
        look: (placeMs: Long, reachMs: Long, aroundMs: Long) -> Look): BorrowFit {
        val same = BorrowRules.sameLength(videoMs, copyMs)
        // (the video's own length when they're alike, so that the next copy is compared with what was read already)
        val places = PLACES.map { ((if (same) videoMs else minOf(videoMs, copyMs)) * it).toLong() }
        // Either the viewer or the independent check must be in
        // the middle, so even a shared intro AND credits can't open the mixer.
        val here = maxOf(preview?.atMs ?: 0, NARROW_MS)
        val third = BorrowListen.third(here, videoMs)
        val anchor = if (third == 1) 0 else 1
        val local = preview != null && nearby != null && videoMs >= 6 * DUB_MS &&
            here + DUB_MS + NARROW_MS <= minOf(videoMs, copyMs) &&
            places.indices.all { BorrowListen.third(places[it], videoMs) == it && (it == third || abs(places[it] - here) >= DUB_MS) }
        var deaf = false
        var wide = 0
        fun at(place: Long, reach: Long, around: Long): Long? {
            if (reach == WIDE_MS) wide++
            return look(place, reach, around).also { if (!it.heard) deaf = true }.offMs?.also { hits[place] = it }
        }

        /** Narrow looks around [around] at the places not [found] yet */
        fun round(around: Long, found: Array<Long?>): BorrowFit? {
            fun apart() = found.filterNotNull().let { it.size > 1 && it.max() - it.min() > SAME_MS }
            // The local sample is only for the mixer. Neither the saved verdict nor
            // subsequent searches for cuts can take it for one of the fixed places.
            var missed = -1
            if (local && (found[anchor] != null || found.all { it == null })) {
                val off = found[anchor] ?: at(places[anchor], NARROW_MS, around)
                if (off == null) missed = anchor else {
                    found[anchor] = off
                    val shift = if (preview.room()) nearby(here, off) else null
                    if (shift != null && abs(shift - off) <= SAME_MS) {
                        preview.ready(BorrowWindowMs(here, here + DUB_MS), shift)
                    }
                }
            }
            for (i in places.indices) {
                if (found[i] != null) continue
                if (i != missed) found[i] = at(places[i], NARROW_MS, around)
                // (only once something was found: else it isn't here at all)
                if (found[i] == null && found.any { it != null }) found[i] = at(places[i] + ON_MS, NARROW_MS, around)
                if (apart()) return BorrowFit.Moves
            }
            if (found.all { it == null }) return null
            for (i in places.indices) if (found[i] == null && (0 until i).none { found[it] != null }) {
                found[i] = at(places[i] + ON_MS, NARROW_MS, around)
                if (apart()) return BorrowFit.Moves
            }
            // (two places, and the third isn't near them: with something cut out before or after it, it's further away)
            if (wide < 2 && found.count { it != null } == 2) {
                val i = found.indexOfFirst { it == null }
                found[i] = at(places[i], WIDE_MS, 0)
            }
            return judge(found[0], found[1], found[2])
        }

        if (same) round(0, arrayOfNulls(3))?.let { return it }
        // (with the same length it's hardly ever shifted by more than a narrow look sees)
        for (i in if (same) listOf(1) else listOf(1, 0)) {
            val off = at(places[i], WIDE_MS, 0) ?: continue
            return round(off, arrayOfNulls<Long>(3).also { it[i] = off }) ?: BorrowFit.Unsure(off)
        }
        return if (both && !deaf) BorrowFit.Another else BorrowFit.Unsure(null)
    }

    /** `judge` in the spec, for places of which at least one was found */
    fun judge(first: Long?, middle: Long?, last: Long?): BorrowFit {
        val found = listOfNotNull(first, middle, last).sorted()
        return when {
            found.isEmpty() -> BorrowFit.Unsure(null)
            found.last() - found.first() > SAME_MS -> BorrowFit.Moves
            found.size == 3 -> BorrowFit.Fits(found[1])
            else -> BorrowFit.Unsure(found[(found.size - 1) / 2])
        }
    }

    /** Which two tracks are compared. [both]: in one language, so nothing found there means it's something else. */
    class Pair(val film: Int, val copy: Int, val both: Boolean)

    /**
     * The video's original language when the copy has it too, else another they share, else the dub ([dub]) itself against the
     * video's first. [original]: what a track of the video counts as that doesn't name its language.
     */
    fun pair(film: List<BorrowSpoken>, copy: List<BorrowSpoken>, dub: Int, original: String): Pair? {
        val first = VeraSubtitleStart.spoken(original).ifEmpty { "eng" }
        fun lang(t: BorrowSpoken, none: String) = VeraSubtitleStart.spoken(t.lang).ifEmpty { none }
        val mine = film.indices.filter { film[it].plays && !film[it].commentary }
        val theirs = copy.indices.filter { copy[it].plays && !copy[it].commentary && lang(copy[it], "").isNotEmpty() }
        val shared = mine.mapNotNull { a -> theirs.firstOrNull { lang(copy[it], "") == lang(film[a], first) }?.let { a to it } }
        (shared.firstOrNull { lang(film[it.first], first) == first } ?: shared.firstOrNull())?.let { return Pair(it.first, it.second, true) }
        val own = mine.firstOrNull() ?: return null
        return if (copy.getOrNull(dub)?.plays == true) Pair(own, dub, false) else null
    }

    /**
     * Kept for these two files, so that they're compared once. What couldn't be told is tried again another time. [pieces]: what's
     * known of where it fits. Without it a copy that [BorrowFit.Moves] was looked at in vain.
     */
    fun save(fit: BorrowFit, pieces: BorrowPieces?, anyway: Boolean = false): String? = when (fit) {
        is BorrowFit.Fits -> if (pieces == null) "fits:${fit.offMs}" else "fits:${fit.offMs}:${pieces.save()}"
        BorrowFit.Moves -> if (pieces == null) "cut" else "cut:${pieces.save()}"
        BorrowFit.Another -> "another"
        is BorrowFit.Unsure -> if (anyway) "anyway:${fit.guessMs ?: 0}" else null
    }

    /** [anyway]: it still isn't known, but the viewer said to play it, so it's listened to while it does */
    class Saved(val fit: BorrowFit, val pieces: BorrowPieces?, val anyway: Boolean = false)

    fun saved(of: String?, videoMs: Long): Saved? {
        val word = of?.substringBefore(':') ?: return null
        val rest = of.substringAfter(':', "")
        fun pieces(from: String) = if (from.isEmpty()) null else BorrowPieces.restore(videoMs, from)
        return when (word) {
            "another" -> Saved(BorrowFit.Another, null)
            "fits", "anyway" -> {
                val off = rest.substringBefore(':').toLongOrNull()?.takeIf { abs(it) <= WIDE_MS + NARROW_MS } ?: return null
                if (word == "anyway") return Saved(BorrowFit.Unsure(off), null, anyway = true)
                val more = pieces(rest.substringAfter(':', "")) ?: BorrowPieces(videoMs, DUB_MS, PLACES.associate { (videoMs * it).toLong() to off }, fits = true)
                Saved(BorrowFit.Fits(off), more)
            }
            "cut" -> if (rest.isEmpty()) Saved(BorrowFit.Moves, null) else pieces(rest)?.let { Saved(BorrowFit.Moves, it) }
            else -> null
        }
    }

    /** For the local log */
    fun word(fit: BorrowFit?, map: BorrowMap = BorrowMap.NONE): String = if (map.num != map.den) "speed" else if (!map.simple) "pieces" else when (fit) {
        null -> "none"
        is BorrowFit.Fits -> "fits"
        BorrowFit.Moves -> "moves"
        BorrowFit.Another -> "another"
        is BorrowFit.Unsure -> "unsure"
    }
}

/** The sound of [of] from [fromMs] on for [longMs], and a bit on both sides for its decoder. Stops rather than take what playing needs. */
internal fun BorrowEnd.sound(reader: BorrowReader, fromMs: Long, longMs: Long, stop: () -> Boolean): List<BorrowSample> {
    val fromUs = (fromMs - BorrowSoundEdges.LEAD_MS).coerceAtLeast(0) * 1000
    val toUs = (fromMs + longMs + BorrowSoundEdges.TAIL_MS) * 1000
    val out = ArrayList<BorrowSample>()
    try {
        reader.seek(fromUs)
        while (!reader.ended && (out.isEmpty() || out.last().timeUs < toUs)) {
            if (stop()) throw BorrowStopped()
            if (bytes.left < leaves) throw IOException("the host was asked enough")
            // (a whole file's reader rests with this much ahead)
            val ahead = out.lastOrNull()?.let { ((it.timeUs - fromUs) / 1000).coerceIn(0, BorrowRules.READY_MS) } ?: 0
            out += reader.read(ahead) ?: throw IOException("its sound didn't come")
        }
    } finally {
        reader.rest()
    }
    val first = out.indexOfLast { it.timeUs <= fromUs }.coerceAtLeast(0)
    val last = out.indexOfFirst { it.timeUs >= toUs }.let { if (it < 0) out.size else it + 1 }
    return if (last <= first) emptyList() else out.subList(first, last)
}

internal object BorrowSoundEdges {
    /** A decoder's first sound isn't right yet, and its last comes late */
    const val LEAD_MS = 200L
    const val TAIL_MS = 150L
}
