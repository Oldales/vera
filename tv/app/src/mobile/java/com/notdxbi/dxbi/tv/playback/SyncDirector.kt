package com.notdxbi.dxbi.tv.playback

/**
 * Vera: listens along while a video plays with an addon's subtitles, and says what should show ([SyncRules.kt]). Nothing in
 * here knows of the player or the network: [SubtitleSync] tells it what was heard and where the video is. One thread at a time.
 */
class SyncDirector {
    val sound = SyncSound()
    var state: SyncState? = null
        private set

    /** The files by name: null while one is on its way, and one that couldn't be read has too few lines */
    private val files = HashMap<String, SyncFile?>()
    /** The file the player was asked to show, and the others in its language */
    var asked = ""
        private set
    private var others: List<String> = emptyList()
    private var match: Pair<String, SyncMatch>? = null
    /** The pieces the video played with this file, and at how many its timing was sure */
    private val played = HashSet<Int>()
    private var sure = 0
    /** How many of [COMPARE_AT] are done */
    private var compared = 0
    /** What showed before the file that shows now, should that one turn out not to be had */
    private var before: SyncState? = null
    /** One that fits better, until its timing here is sure */
    private var rival: Triple<String, SyncMatch, Double>? = null

    /**
     * The player was asked for this [file], by the viewer's pick or by itself. [others]: those Vera may show instead.
     * [timing]: what it had before Vera listened (it comes back from a TV). [shows]: the one Vera had put in its place by then.
     */
    fun show(file: String, picked: Boolean, others: List<String>, timing: SyncTiming = SyncTiming.OWN, shows: String = file) {
        this.others = others.filter { it != file }.distinct().take(MOST_OTHERS)
        if (state != null && file == asked && !picked) return
        if (file != asked) compared = 0
        asked = file
        state = SyncState(shows, timing, picked = picked)
        before = null
        startOver()
    }

    fun off() {
        state = null
        asked = ""
        startOver()
    }

    private fun startOver() {
        match = null
        rival = null
        found = false
        played.clear()
        sure = 0
    }

    fun press() { state = state?.pressed() }
    fun again() {
        state = state?.again()
        back()
    }

    /** The file Vera chose can't be had after all. (Held: nothing changes until Reset.) */
    private fun back() {
        val state = state ?: return
        if (state.held || state.file == asked || files[state.file]?.usable != false) return
        this.state = before?.again() ?: SyncState(asked)
        before = null
        startOver()
    }

    /** The files to fetch now: the others only once it's nearly time to compare them */
    fun wanted(): List<String> {
        val state = state ?: return emptyList()
        if (state.held) return emptyList()
        val all = if (!state.picked && sound.pieces >= COMPARE_AT[0] - SOON) listOf(state.file) + others else listOf(state.file)
        return all.filter { it !in files }.onEach { files[it] = null }
    }

    /** [file] is null when it can't be had */
    fun fetched(name: String, file: SyncFile?) {
        files[name] = file ?: SyncFile(emptyList())
        if (file != null) return
        if (rival?.first == name) rival = null
        back()
    }

    /** Whether Vera can tell anything about the file that shows */
    val follows get() = state?.let { files[it.file]?.usable } ?: false
    /** The file that shows is still on its way */
    val waits get() = state?.let { files[it.file] == null } ?: false

    /** Its timing was sure at some moment since it shows */
    var found = false
        private set

    /** The timing at the last [step] was sure */
    var certain = false
        private set

    /** A new look at the file that shows, by all that was heard ([SyncHearing]). Null while there's nothing to look at. */
    fun look(): ((Int) -> SyncGuess)? = state?.let { files[it.file] }?.takeIf { it.usable }?.let { SyncMatch(sound, it)::timing }

    /** The video is at [now] seconds */
    fun step(now: Double) {
        certain = false
        val state = state ?: return
        val file = files[state.file]?.takeIf { it.usable } ?: return
        if (state.held || sound.pieces == 0) return
        val piece = (now / SyncEar.PIECE_S).toInt()
        val match = match?.takeIf { it.first == state.file }?.second ?: SyncMatch(sound, file).also { this.match = state.file to it }
        val guess = match.timing(piece)
        certain = guess.sure
        if (guess.sure) found = true
        if (sound.knows(piece) && played.add(piece) && guess.sure) sure++
        var next = state.guessed(guess, now)
        if (!next.picked) next = compare(next, piece, now)
        if (next.file == state.file && !next.told && SyncState.wrong(played.size, sure)) next = instead(next, piece) ?: next.heard(played.size, sure)
        if (next.file != state.file) {
            before = state
            startOver()
            found = true
        }
        this.state = next
    }

    /** At a few moments early on: does another file go with the sound better? */
    private fun compare(state: SyncState, piece: Int, now: Double): SyncState {
        if (compared < COMPARE_AT.size && sound.pieces >= COMPARE_AT[compared] && others.none { it in files && files[it] == null }) {
            while (compared < COMPARE_AT.size && sound.pieces >= COMPARE_AT[compared]) compared++
            val own = SyncMatch(sound, files.getValue(state.file)!!).fit()
            rival = usable(alike = true).map { (name, file) -> SyncMatch(sound, file).let { Triple(name, it, it.fit() - own) } }
                .maxByOrNull { it.third }?.takeIf { it.third > SyncState.CLEARLY }
        }
        val (name, match, lead) = rival ?: return state
        val guess = match.timing(piece)
        return if (guess.sure) state.better(name, lead, guess.timing) else state
    }

    /** This one is of another episode, it seems. Is there one that isn't? */
    private fun instead(state: SyncState, piece: Int): SyncState? {
        if (state.picked) return null
        val (name, file) = usable().map { it to SyncMatch(sound, it.second).fit() }.sortedByDescending { it.second }.take(TRIED).map { it.first }
            .firstOrNull { SyncMatch(sound, it.second).sure() > 2 * SyncState.CHANCE } ?: return null
        val guess = SyncMatch(sound, file).timing(piece)
        return state.better(name, Double.MAX_VALUE, if (guess.sure) guess.timing else SyncTiming.OWN)
    }

    /** [alike]: sounds are written out in it or not, as in the one the player was asked for */
    private fun usable(alike: Boolean = false) = (others + asked).filter { it != state?.file }.mapNotNull { name ->
        files[name]?.takeIf { it.usable && !(alike && it.describes != files[asked]?.describes) }?.let { name to it }
    }

    private companion object {
        /** Two, four and eight minutes of sound */
        val COMPARE_AT = intArrayOf(24, 48, 96)
        const val SOON = 6
        const val MOST_OTHERS = 9
        const val TRIED = 3
    }
}
