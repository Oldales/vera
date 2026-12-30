package com.notdxbi.dxbi.tv.playback

import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.round

/** One line of a subtitle file, in seconds */
class SyncLine(val from: Double, val to: Double, val text: String)

/**
 * Vera: where in the subtitle file a moment of the video is: [speed] times the moment [shift] seconds later. A file made
 * for a video that ran faster has another speed. (`Timing` in vera/proofs/SubtitleSyncSpec.lean.)
 */
data class SyncTiming(val speed: Double = 1.0, val shift: Double = 0.0) {
    fun at(video: Double) = speed * (video + shift)

    companion object {
        val OWN = SyncTiming()
    }
}

/** What the listener makes of a file at one moment */
class SyncGuess(val timing: SyncTiming, val certainty: Double) {
    val sure get() = certainty >= SURE

    companion object {
        const val SURE = 0.95
    }
}

/**
 * A subtitle file as the listener sees it: is there a line at each moment, one just starting, one just over. Sound effects,
 * songs and adverts say nothing about speech, so they're left out.
 */
class SyncFile(lines: List<SyncLine>) {
    private val spoken = lines.mapNotNull { line ->
        // (a time no video has would take all the memory there is: [states] goes on until the last line)
        if (!(line.from >= 0 && line.to <= LATEST_S)) null
        else if (line.to - line.from <= 0 || line.to - line.from >= LONGEST_S || NOT_SPEECH.containsMatchIn(line.text)) null
        else line.takeIf { WORD.containsMatchIn(line.text.replace(ASIDE, "")) }
    }.sortedBy { it.from }

    /** It says what can be heard besides speech, for who can't hear it */
    val describes = lines.isNotEmpty() && lines.count { ASIDE.containsMatchIn(it.text) } > lines.size * DESCRIBES

    /** Too few to tell anything by */
    val usable get() = spoken.size >= FEWEST

    /** What it does at each look, as if it ran at the video's speed, for each of [SyncMatch.SPEEDS] */
    internal val states: List<ByteArray> by lazy { SyncMatch.SPEEDS.map(::states) }

    private fun states(speed: Double): ByteArray {
        val size = (((spoken.lastOrNull()?.to ?: 0.0) + 1) / speed * SyncEar.PER_S).toInt() + 1
        val made = ByteArray(size)
        fun at(time: Double) = round(time / speed * SyncEar.PER_S).toInt().coerceIn(0, size)
        for (line in spoken) {
            for (i in at(line.from - NEAR_S) until at(line.from)) if (made[i] == AWAY) made[i] = BEFORE
            made.fill(AFTER, at(line.to), max(at(line.to), at(line.to + NEAR_S)))
            made.fill(DURING, at(line.from), max(at(line.from), at(line.to)))
            if (line.to - line.from > LONG_S) made.fill(LONG, at(line.from + LONG_S), at(line.to))
            made.fill(ENDS, at(max(line.from, line.to - EDGE_S)), at(line.to))
            made.fill(STARTS, at(line.from), at(min(line.to, line.from + EDGE_S)))
        }
        return made
    }

    internal companion object {
        const val AWAY: Byte = 0
        private const val BEFORE: Byte = 1
        private const val STARTS: Byte = 2
        private const val DURING: Byte = 3
        private const val ENDS: Byte = 4
        private const val AFTER: Byte = 5
        private const val LONG: Byte = 6
        const val FEWEST = 80
        private const val DESCRIBES = 0.03
        private const val LONGEST_S = 15.0
        private const val LATEST_S = 24 * 3600.0
        private const val NEAR_S = 0.4
        private const val EDGE_S = 0.5
        private const val LONG_S = 3.0
        private val NOT_SPEECH = Regex("[♪♫#]|www\\.|opensubtitles|subtitle|synced|https?:", RegexOption.IGNORE_CASE)
        private val ASIDE = Regex("\\[[^\\]]*\\]|\\([^)]*\\)")
        private val WORD = Regex("[\\p{L}\\p{Nd}]")
    }
}

/** The pieces of the video that were heard ([SyncEar]), however the viewer jumped around in it */
class SyncSound {
    private val levels = HashMap<Int, ByteArray>()
    /** Their numbers, in order */
    internal val heard = ArrayList<Int>()
    val pieces get() = heard.size

    fun hear(number: Int, levels: ByteArray) {
        val place = heard.binarySearch(number)
        if (place >= 0) return
        heard.add(-place - 1, number)
        this.levels[number] = levels
    }

    fun knows(number: Int) = number in levels
    internal fun levels(number: Int) = levels.getValue(number)

    /** The last [most] that were heard up to [number], with it */
    internal fun upTo(number: Int, most: Int): List<Int> {
        val place = heard.binarySearch(number)
        val end = if (place >= 0) place + 1 else -place - 1
        return heard.subList(max(0, end - most), end)
    }
}

/**
 * Finds a subtitle [file]'s timing by the speech in [sound]. For every shift up to [REACH_S] seconds and each of [SPEEDS] it
 * keeps how likely that one is, and goes by all that was heard so far and by what is loaded ahead. From one piece to the next
 * the timing mostly stays; now and then it creeps a little, or jumps, as where a scene was cut or an advert left out.
 *
 * How the numbers were found, and what they get right: `tv/README.md`.
 */
class SyncMatch(private val sound: SyncSound, private val file: SyncFile) {
    private var chances: DoubleArray? = null
    /** The piece [chances] are at, with it counted */
    private var at = 0
    /** The piece they're at was heard by then. One that comes in later is counted after all. */
    private var counted = false
    /** What the pieces ahead say, so each is worked out once */
    private val ahead = HashMap<Int, FloatArray>()

    /** The timing at piece [now] of the video */
    fun timing(now: Int): SyncGuess {
        val before = until(now)
        val both = DoubleArray(before.size) { 1.0 }
        val last = sound.upTo(now + AHEAD, 1).firstOrNull() ?: now
        for (number in last downTo now + 1) {
            said(number)?.let { times(both, it) }
            moved(both, USUAL)
            level(both)
        }
        for (i in both.indices) both[i] *= before[i]
        return best(both)
    }

    private fun until(now: Int): DoubleArray {
        val before = chances
        if (before != null && now >= at && now - at <= AHEAD) {
            if (!counted && sound.knows(at)) count(before)
            while (at < now) {
                at++
                moved(before, USUAL)
                count(before)
            }
            ahead.keys.removeAll { it <= now }
            return before
        }
        // (new, or a jump: from what was heard before this moment)
        val made = start()
        var from: Int? = null
        for (number in sound.upTo(now, BEHIND)) {
            from?.let { repeat(min(number - it, FAR)) { moved(made, USUAL) } }
            from = number
            times(made, likely(number))
            level(made)
        }
        from?.let { repeat(min(now - it, FAR)) { moved(made, USUAL) } }
        ahead.keys.removeAll { it <= now || it > now + AHEAD }
        chances = made
        at = now
        counted = sound.knows(now)
        return made
    }

    private fun count(chances: DoubleArray) {
        counted = sound.knows(at)
        said(at)?.let { times(chances, it) }
        level(chances)
    }

    private fun said(number: Int): FloatArray? =
        if (sound.knows(number)) ahead.getOrPut(number) { likely(number) } else null

    /** The likeliest timing, with all that is next to it */
    private fun best(chances: DoubleArray): SyncGuess {
        var most = -1.0
        var speed = 0
        var place = 0
        for (s in SPEEDS.indices) {
            var sum = 0.0
            for (i in -NEXT_TO until SHIFTS) {
                if (i + NEXT_TO < SHIFTS) sum += chances[s * SHIFTS + i + NEXT_TO]
                if (i - NEXT_TO - 1 >= 0) sum -= chances[s * SHIFTS + i - NEXT_TO - 1]
                if (i >= 0 && sum > most) { most = sum; speed = s; place = i }
            }
        }
        var sum = 0.0
        var middle = 0.0
        for (i in max(0, place - NEXT_TO)..min(SHIFTS - 1, place + NEXT_TO)) {
            sum += chances[speed * SHIFTS + i]
            middle += i * chances[speed * SHIFTS + i]
        }
        return SyncGuess(SyncTiming(SPEEDS[speed], (middle / sum - MIDDLE) / SyncEar.PER_S), most / chances.sum())
    }

    /** How well the file goes with the first [count] pieces heard: only to compare with another file */
    fun fit(count: Int = sound.pieces): Double {
        val chances = start()
        var total = 0.0
        for ((i, number) in sound.heard.take(count).withIndex()) {
            if (i > 0) moved(chances, STEADY)
            val raw = weigh(number)
            val top = raw.max()
            var sum = 0.0
            for (j in chances.indices) {
                chances[j] *= exp((raw[j] - top).toDouble())
                sum += chances[j]
            }
            total += ln(sum) + top
            for (j in chances.indices) chances[j] /= sum
        }
        return total
    }

    /** At how many of the pieces heard the timing is sure, going by those before and just after each */
    fun sure(): Int = SyncMatch(sound, file).let { fresh -> sound.heard.count { fresh.timing(it).sure } }

    // ---- The chances

    private fun likely(number: Int): FloatArray {
        val made = weigh(number)
        val top = made.max()
        for (i in made.indices) made[i] = exp(made[i] - top) + 1e-12f
        return made
    }

    /** What piece [number] says about every shift at every speed */
    private fun weigh(number: Int): FloatArray {
        val levels = sound.levels(number)
        val made = FloatArray(SPEEDS.size * SHIFTS)
        val under = ByteArray(SHIFTS + SyncEar.LOOKS)
        for (s in SPEEDS.indices) {
            val states = file.states[s]
            val from = number * SyncEar.LOOKS - MIDDLE
            under.fill(SyncFile.AWAY)
            val first = max(0, -from)
            val end = min(under.size, states.size - from)
            if (end > first) states.copyInto(under, first, from + first, from + end)
            val sums = FloatArray(SHIFTS)
            for (look in 0 until SyncEar.LOOKS) {
                val says = SAYS[levels[look].toInt()]
                for (i in 0 until SHIFTS) sums[i] += says[under[look + i].toInt()]
            }
            sums.copyInto(made, s * SHIFTS)
        }
        return made
    }

    private class Moves(val jump: Double, val creep: Double)

    private val sumsBefore = DoubleArray(SHIFTS + 1)

    /** One piece on: mostly it stays, sometimes it creeps a step, seldom it jumps, half of those to somewhere near */
    private fun moved(chances: DoubleArray, moves: Moves) {
        for (s in SPEEDS.indices) {
            val row = s * SHIFTS
            for (i in 0 until SHIFTS) sumsBefore[i + 1] = sumsBefore[i] + chances[row + i]
            val any = 0.5 * moves.jump * sumsBefore[SHIFTS] / SHIFTS
            val near = 0.5 * moves.jump / (2 * NEAR)
            val stays = 1 - moves.jump - moves.creep
            var before = 0.0
            for (i in 0 until SHIFTS) {
                val here = chances[row + i]
                val after = if (i + 1 < SHIFTS) chances[row + i + 1] else 0.0
                chances[row + i] = stays * here + moves.creep / 2 * (before + after) + any +
                    near * (sumsBefore[min(SHIFTS, i + NEAR + 1)] - sumsBefore[max(0, i - NEAR)])
                before = here
            }
        }
    }

    private fun times(chances: DoubleArray, by: FloatArray) {
        for (i in chances.indices) chances[i] *= by[i].toDouble()
    }

    private fun level(chances: DoubleArray) {
        val top = chances.max()
        for (i in chances.indices) chances[i] /= top
    }

    companion object {
        /** The video's own, and films (24 a second) shown as European TV did (25), or the other way round */
        val SPEEDS = doubleArrayOf(1.0, 25025.0 / 24000, 24000.0 / 25025)
        const val REACH_S = 120
        private const val MIDDLE = REACH_S * SyncEar.PER_S
        private const val SHIFTS = 2 * MIDDLE + 1
        /** Pieces ahead that count: more than the player loads */
        const val AHEAD = 18
        /** After a jump, how many pieces from before it count */
        private const val BEHIND = 120
        /** A gap this long says as little as any longer one */
        private const val FAR = 60
        private const val NEXT_TO = 7
        private const val NEAR = 15 * SyncEar.PER_S
        private val USUAL = Moves(jump = 0.005, creep = 0.05)
        private val STEADY = Moves(jump = 0.001, creep = 0.02)

        /** Before anything was heard: most files are right as they are, or not far off, at the video's speed */
        private fun start(): DoubleArray {
            val made = DoubleArray(SPEEDS.size * SHIFTS)
            for (i in 0 until SHIFTS) {
                val off = abs(i - MIDDLE) / SyncEar.PER_S.toDouble()
                var chance = 0.7 * (0.6 * exp(-off / 8) / 16 / SyncEar.PER_S + 0.4 / SHIFTS)
                if (off <= 0.25) chance += 0.3 / 13
                for (s in SPEEDS.indices) made[s * SHIFTS + i] = chance * if (s == 0) 0.99 else 0.005
            }
            return made
        }

        /** For how much speech there is (across) and what the file does then (down): how much likelier that is when they belong
         *  together, as a logarithm. From episodes whose subtitles are known to be right; a part of all speech has no line. */
        private val LEARNT = arrayOf(
            floatArrayOf(0.4410f, -0.0879f, -0.3356f, -0.4575f, -0.5622f, -0.6604f, -0.7262f, -0.9371f),
            floatArrayOf(0.3711f, 0.4435f, -0.0088f, -0.3422f, -0.5126f, -0.7004f, -0.9370f, -1.1237f),
            floatArrayOf(-0.9312f, -0.0867f, 0.1095f, 0.3445f, 0.5253f, 0.5837f, 0.6140f, 0.4171f),
            floatArrayOf(-1.8922f, -0.4480f, -0.0095f, 0.1957f, 0.3983f, 0.5641f, 0.6737f, 0.8371f),
            floatArrayOf(-1.4984f, 0.2213f, 0.5221f, 0.6175f, 0.5805f, 0.5352f, 0.4287f, 0.5057f),
            floatArrayOf(-0.3800f, 0.9246f, 0.9349f, 0.6663f, 0.1840f, -0.2028f, -0.3897f, -0.5144f),
            floatArrayOf(-1.7698f, 0.0215f, 0.2544f, 0.3880f, 0.6438f, 0.5553f, 0.4875f, 0.6968f),
        )
        /** (looks that follow each other mostly say the same, so each counts for little) */
        private const val COUNTS = 0.07f
        private val SAYS = Array(SyncEar.LEVELS) { level -> FloatArray(LEARNT.size) { LEARNT[it][level] * COUNTS } }
    }
}
