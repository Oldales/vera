package com.notdxbi.dxbi.tv.playback

import kotlin.math.abs

/** One of a TV's picture modes. [rate]: refreshes in 1000 seconds (23976, 59940). [hdr]: it shows every HDR kind the mode at
 *  home shows. [free]: the TV gets there from home without a black screen, which Media3 asks for by itself */
internal data class VeraMode(
    val id: Int, val width: Int, val height: Int, val rate: Int, val hdr: Boolean = true, val free: Boolean = false,
)

/** Which picture mode a film gets. The rules, and what they promise, are in TvFrameRateSpec.lean: keep the two the same */
internal object VeraFilmMode {
    /** rate × time comes to this for one refresh a picture */
    private const val UNIT = 1_000_000_000_000L
    private val BELIEVABLE = 4_000_000L..200_000_000L

    /** How long a picture of the film lasts, in nanoseconds; null when a file doesn't say, or says nonsense */
    fun known(ns: Long): Long? = ns.takeIf { it in BELIEVABLE }

    /** The same from pictures a second, as an MP4 or an HLS playlist gives them */
    fun ofRate(perSecond: Float): Long? = if (perSecond > 0f && perSecond.isFinite()) known(Math.round(1e9 / perSecond)) else null

    private class Fit(val tier: Int, val times: Long, val off: Long) : Comparable<Fit> {
        override fun compareTo(other: Fit) = compareValuesBy(this, other, { it.tier }, { it.times }, { it.off })
    }

    private fun fit(film: Long, mode: VeraMode): Fit {
        val refreshes = mode.rate * film
        val times = (2 * refreshes + UNIT) / (2 * UNIT)
        val off = abs(refreshes - times * UNIT)
        val tier = when {
            times == 0L -> 2
            off * 2000 <= times * UNIT -> 0
            off * 500 <= times * UNIT -> 1
            else -> 2
        }
        return Fit(tier, times, off)
    }

    /** 0: every picture stays on for the same whole number of refreshes. 1: nearly (24 for 23.976). 2: it judders */
    fun tier(film: Long, mode: VeraMode): Int = fit(film, mode).tier

    /** The mode to ask for, or null to leave the TV as it is */
    fun choose(film: Long?, home: VeraMode, modes: List<VeraMode>): VeraMode? {
        if (film == null) return null
        val usable = modes.filter { it.width == home.width && it.height == home.height && it.hdr }
        val best = usable.minByOrNull { fit(film, it) } ?: return null
        val staying = minOf(tier(film, home), usable.filter { it.free }.minOfOrNull { tier(film, it) } ?: 2)
        return best.takeIf { tier(film, it) < staying }
    }

    /** Whether Vera may turn the screen black for a moment. [pref]: Android's "Match content frame rate", which an app can
     *  read since Android 12 (2: always). Before that only Vera's own [switch] says so */
    fun allowed(sdk: Int, pref: Int, switch: Boolean): Boolean = if (sdk >= 31) pref == 2 else switch
}

/**
 * When a player asks for a mode, waits for it and lets it go (Hold in TvFrameRateSpec.lean). Main thread only; [now] in ms.
 * [carried]: the mode at home and the one asked for, from the player this one takes over from. [moved]: when the TV may just
 * have changed for that one
 */
internal class VeraModeHold(private val may: Boolean, shown: Int, carried: Pair<Int, Int>? = null, private var moved: Long? = null) {
    private val from = carried.takeIf { may }
    /** The mode the TV has without Vera */
    val home: Int = from?.first ?: shown
    /** What the window asks for; 0: nothing, and Android goes home by itself */
    var ask: Int = from?.second ?: 0
        private set
    /** Picture and sound may start */
    var free: Boolean = !may
        private set
    var decided: Boolean = !may
        private set
    private var shown = shown
    private var mine = ask
    private var since = 0L
    private var there: Long? = null
    private var away = false

    val target: Int get() = if (ask == 0) home else ask
    /** The mode didn't come: [decide]'s pick, once */
    var refused: Int = 0
        private set

    /** [pick]: 0 for none */
    fun decide(pick: Int, now: Long) {
        if (decided) return
        ask = if (away) 0 else pick
        mine = pick
        decided = true
        waitFrom(now)
    }

    /** Until the TV has the mode and shows a picture again, whoever asked for the change */
    private fun waitFrom(now: Long) {
        since = now
        there = if (target == shown) moved else null
        free = !may || away || target == shown && moved.let { it == null || it + SETTLE_MS <= now }
    }

    fun display(mode: Int, now: Long) {
        if (mode != shown) moved = now
        shown = mode
        there = if (mode == target) there ?: now else null
    }

    fun tick(now: Long) {
        if (free || !decided) return
        val came = there
        when {
            since + LIMIT_MS <= now -> if (came == null) refuse()
            came != null -> if (came + SETTLE_MS > now) return
            since + CHANGE_MS <= now -> refuse()
            else -> return
        }
        free = true
    }

    private fun refuse() {
        refused = ask
        ask = 0
        mine = 0
    }

    /** When [tick] has something to say next */
    fun due(): Long? = if (free || !decided) null else minOf(since + LIMIT_MS, there?.plus(SETTLE_MS) ?: (since + CHANGE_MS))

    /** In the background */
    fun leave() {
        ask = 0
        free = true
        away = true
    }

    /** The TV went home meanwhile, so the film waits for it once more */
    fun back(now: Long) {
        ask = mine
        away = false
        if (decided && mine != 0) waitFrom(now)
    }

    /** To the next player, while this one's window still covers the screen */
    fun handOver(): Pair<Int, Int>? = if (ask == 0) null else home to ask

    companion object {
        /** The most the change takes to begin */
        const val CHANGE_MS = 3_000L
        /** How long the picture takes to come back after it: Android's own guide says two seconds */
        const val SETTLE_MS = 2_000L
        const val LIMIT_MS = 5_000L
    }
}
