package com.notdxbi.dxbi.tv.playback

import java.util.concurrent.ConcurrentHashMap

/** A language the video doesn't have and another copy says it does (vera/playback/borrow-audio.js) */
data class BorrowLanguage(val name: String, val code: String, val region: String = "")

/** A sound track, as far as choosing one goes */
data class BorrowSpoken(val lang: String?, val label: String?, val plays: Boolean, val commentary: Boolean = false)

/** What opening another copy found */
data class BorrowFound(val opened: Boolean, val spoken: Boolean, val lengthMs: Long, val pieces: Boolean)

/**
 * When the player borrows the sound of another copy, when it plays another copy instead, how often a host may be asked, and
 * what is read next. Pure, as proved in `vera/proofs/BorrowAudioSpec.lean`.
 */
object BorrowRules {
    /** Copies whose lengths are this close lined up as they are, every one of 23; of the others half didn't */
    const val CLOSE_MS = 500L
    /** With less sound than this ahead, a low-token link may read the file whole in one answer (a [BorrowStream]) */
    const val FRONT_MS = 15_000L
    /** A low-token stream stays open until there's this much when the film has enough buffered */
    const val ENOUGH_MS = FRONT_MS + 5_000L
    /** The player turns to borrowed sound with this much there. A thin film's low-token stream opens again below it. */
    const val READY_MS = 3_500L
    /** When the film has little buffered, a low-token stream stops once sound is ready plus a small margin */
    const val READY_MARGIN_MS = 5_500L
    /** Below this much video buffered, the film must not share half the line for long */
    const val FILM_LOW_MS = 10_000L
    /** With no sound there yet, a round only takes the places this close to what's needed: more would come later, and out of the film's line */
    const val WINDOW_MS = 8_000L
    /** With less than this the film is about to stop */
    const val FILM_EMPTY_MS = 1_000L
    /** Longest a thin-buffer film may be made to share a low-token whole-file stream */
    const val MAX_STREAM_MS = 8_000L
    /** A non-seek discontinuity only cancels priming if it moves the position at least this far */
    const val JUMP_MS = 500L
    const val SIDE_BY_SIDE = 100

    fun sameLength(videoMs: Long, copyMs: Long) = videoMs > 0 && copyMs > 0 && kotlin.math.abs(videoMs - copyMs) <= CLOSE_MS

    fun fits(videoMs: Long, found: BorrowFound) = found.opened && found.spoken && sameLength(videoMs, found.lengthMs) && found.pieces

    fun isJump(oldMs: Long, newMs: Long, seek: Boolean): Boolean =
        newMs >= 0 && (seek || oldMs < 0 || kotlin.math.abs(newMs - oldMs) >= JUMP_MS)

    fun limit(streams: Boolean, filmBufMs: Long): Long =
        if (filmBufMs < FILM_LOW_MS) (if (streams) READY_MARGIN_MS else READY_MS)
        else if (streams) ENOUGH_MS else FRONT_MS

    fun mayStream(aheadMs: Long, left: Long, filmBufMs: Long, streamMs: Long, streams: Boolean): Boolean =
        left < (if (streams) BorrowPace.ENOUGH else BorrowPace.RESERVE) &&
            aheadMs < limit(streams, filmBufMs) &&
            (filmBufMs >= FILM_LOW_MS || streamMs < MAX_STREAM_MS)

    /** How far past the last sound a round looks for more. It grows with what's there: far places together take fewer requests. */
    fun window(aheadMs: Long): Long = maxOf(WINDOW_MS, 4 * aheadMs)

    /** With this much sound the film has the line to itself; sooner when it's about to stop */
    fun restAt(filmBufMs: Long): Long = when {
        filmBufMs < FILM_EMPTY_MS -> READY_MARGIN_MS
        filmBufMs < FILM_LOW_MS -> FRONT_MS
        else -> Long.MAX_VALUE
    }

    enum class Read { WHOLE, ROUND, WIDEN, REST }

    /**
     * [aheadMs]: sound without a gap from where the video is. [open]: places in the file begun and not finished. [lowMs]: how
     * little ahead starts a new lot. [left]: requests the host may still be sent now, in thousandths. [streams]: a stream is open.
     * [filmBufMs]: how much video the player has buffered ahead; with little, sound past [restAt] waits for it. [streamMs]: elapsed time of the current stream (or capped).
     */
    fun next(
        aheadMs: Long, lowMs: Long, left: Long, open: Int, more: Boolean, streams: Boolean,
        filmBufMs: Long = Long.MAX_VALUE, streamMs: Long = 0L,
    ): Read = when {
        mayStream(aheadMs, left, filmBufMs, streamMs, streams) -> if (open > 0) Read.WHOLE else if (more) Read.WIDEN else Read.REST
        open > 0 -> if (left < BorrowPace.RESERVE || aheadMs >= restAt(filmBufMs)) Read.REST else Read.ROUND
        more && aheadMs < lowMs -> Read.WIDEN
        else -> Read.REST
    }

    private val LATIN = Regex("""latin|\blat[ao]m\b|m[eé]xic|\b419\b""", RegexOption.IGNORE_CASE)
    private val BRAZIL = Regex("""bra[sz]il""", RegexOption.IGNORE_CASE)
    private fun described(label: String?) = VeraLanguageMenu.described(label)

    /** Whether a track is the kind of the language its region names; null when the track doesn't say */
    private fun region(track: BorrowSpoken): String? {
        val tag = track.lang.orEmpty().lowercase(java.util.Locale.ROOT)
        val label = track.label.orEmpty()
        val code = VeraSubtitleStart.spoken(track.lang)
        return when {
            code == "por" && ("-br" in tag || BRAZIL.containsMatchIn(label)) -> "brazil"
            code == "spa" && (Regex("""^(es|spa)-(?!es)""").containsMatchIn(tag) || LATIN.containsMatchIn(label)) -> "latin"
            '-' in tag -> ""
            else -> null
        }
    }

    /** The track to borrow, the right kind of the language first; -1 when there's none in it */
    fun track(tracks: List<BorrowSpoken>, want: BorrowLanguage): Int =
        tracks.indices.filter { i ->
            val t = tracks[i]
            t.plays && !t.commentary && !described(t.label) && VeraSubtitleStart.spoken(t.lang) == VeraSubtitleStart.spoken(want.code)
        }.minByOrNull { i -> when (region(tracks[i])) { want.region -> 0; null -> 1; else -> 2 } } ?: -1

    /** None of a file's tracks is in this language in a kind the phone plays, whatever its name says */
    fun lacks(tracks: List<BorrowSpoken>, want: BorrowLanguage) =
        tracks.none { it.plays && VeraSubtitleStart.spoken(it.lang).let { l -> l.isEmpty() || l == VeraSubtitleStart.spoken(want.code) } }

    /** The video has this language itself. Sound that doesn't name its language counts as [original]. */
    fun has(own: List<BorrowSpoken>, want: BorrowLanguage, original: String): Boolean = own.any { t ->
        !t.commentary && VeraSubtitleStart.spoken(t.lang).ifEmpty { VeraSubtitleStart.spoken(original).ifEmpty { "eng" } } == VeraSubtitleStart.spoken(want.code) &&
            (region(t) == null || region(t) == want.region)
    }
}

/**
 * Whose sound plays (the spec's section 5). Each choice of the viewer is a new turn, and what comes for an older one
 * changes nothing.
 */
class BorrowTurns {
    enum class Sound { OWN, GETTING, BORROWED }
    enum class Answer { BORROW, SWITCH, STAY }

    var sound = Sound.OWN
        private set
    var turn = 0
        private set
    /** The turn whose sound plays */
    private var plays = 0

    /** A language from another copy; what's borrowed already plays on meanwhile */
    fun pick(): Int {
        turn++
        if (sound != Sound.BORROWED) sound = Sound.GETTING
        return turn
    }

    fun pickOwn() { turn++; sound = Sound.OWN }

    /** Whether to do as [answer] says */
    fun found(of: Int, answer: Answer): Boolean {
        if (of != turn) return false
        when (answer) {
            Answer.BORROW -> { sound = Sound.BORROWED; plays = of }
            Answer.SWITCH -> Unit
            Answer.STAY -> if (sound == Sound.GETTING) sound = Sound.OWN
        }
        return true
    }

    /** Whether that was the sound that plays */
    fun lost(of: Int): Boolean {
        if (sound != Sound.BORROWED || plays != of) return false
        sound = Sound.OWN
        return true
    }

    /** The current borrowed copy must be selected and have played some sound on that selection. */
    fun heard(has: BorrowLanguage?, activeSlot: String?, selectedSlot: String?, played: Boolean): String? =
        has?.name?.takeIf { sound == Sound.BORROWED && played && activeSlot != null && activeSlot == selectedSlot }

    companion object {
        /** What a language that was remembered may do on its own: never change what plays */
        fun byItself(answer: Answer) = if (answer == Answer.SWITCH) Answer.STAY else answer
    }
}

/**
 * How often one host may be asked: 150 requests at once, then one a second, so never over 210 in a minute. TorBox locks a
 * home address out for an hour at about 300 (counted by request, whatever its size).
 */
class BorrowPace(private val nowMs: () -> Long) {
    private var left = FULL
    private var at = nowMs()

    private fun fill() {
        val now = nowMs()
        left = minOf(FULL, left + (now - at).coerceAtLeast(0))
        at = now
    }

    /** 0: go ahead, it's counted. Else how long to wait before asking again. */
    @Synchronized
    fun ask(): Long {
        fill()
        if (left < ONE) return ONE - left
        left -= ONE
        return 0
    }

    @Synchronized
    fun left(): Long { fill(); return left }

    companion object {
        const val ONE = 1000L
        const val FULL = 150 * ONE
        const val RESERVE = 20 * ONE
        /** A stream that is open goes on until there are this many again, or each new one would end it and the next would open another */
        const val ENOUGH = 2 * RESERVE

        private val hosts = ConcurrentHashMap<String, BorrowPace>()

        /** One for the whole app: another video, or another try, asks the same host */
        fun of(host: String): BorrowPace = hosts.getOrPut(host) { BorrowPace { System.nanoTime() / 1_000_000 } }
    }
}
