package com.notdxbi.dxbi.tv.playback

import java.util.concurrent.ConcurrentHashMap

/** A language the video doesn't have and another copy says it does (vera/playback/borrow-audio.js) */
data class BorrowLanguage(val name: String, val code: String, val region: String = "")

/** A sound track, as far as choosing one goes */
data class BorrowSpoken(val lang: String?, val label: String?, val plays: Boolean, val commentary: Boolean = false)

/** A subtitle track in a borrowed copy, as far as choosing a matching full text track goes (`BorrowAudioSpec.lean` section 8). */
data class BorrowSubtitleTrack(
    override val lang: String?,
    override val label: String?,
    val supported: Boolean,
    override val forced: Boolean = false,
    override val caption: Boolean = false,
    val commentary: Boolean = false,
) : VeraSubtitleInfo {
    override val source: Int get() = VeraSubtitles.IN_FILE
}

/** What opening another copy found */
data class BorrowFound(val opened: Boolean, val spoken: Boolean, val lengthMs: Long, val pieces: Boolean)

/**
 * When the player borrows the sound of another copy, when it plays another copy instead, how often a host may be asked, and
 * what is read next. Pure, as proved in `vera/proofs/BorrowAudioSpec.lean`.
 */
object BorrowRules {
    /** Copies whose lengths are this close lined up as they are, every one of 23; of the others half didn't */
    const val CLOSE_MS = 500L
    /** With less sound than this ahead, the next stretch of the file is read whole */
    const val FRONT_MS = 15_000L
    const val SIDE_BY_SIDE = 100

    fun sameLength(videoMs: Long, copyMs: Long) = videoMs > 0 && copyMs > 0 && kotlin.math.abs(videoMs - copyMs) <= CLOSE_MS

    fun fits(videoMs: Long, found: BorrowFound) = found.opened && found.spoken && sameLength(videoMs, found.lengthMs) && found.pieces

    enum class Read { WHOLE, ROUND, WIDEN, REST }

    /**
     * [aheadMs]: sound without a gap from where the video is. [open]: places in the file begun and not finished. [lowMs]: how
     * little ahead starts a new lot. [left]: requests the host may still be sent now, in thousandths.
     */
    fun next(aheadMs: Long, lowMs: Long, left: Long, open: Int, more: Boolean): Read = when {
        aheadMs < FRONT_MS -> if (open > 0) Read.WHOLE else if (more) Read.WIDEN else Read.REST
        open > 0 -> if (left < BorrowPace.RESERVE) Read.REST else Read.ROUND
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

    /** The best full text subtitle track in the borrowed copy for [want] (`BorrowAudioSpec.lean` section 8):
     *  never bitmap, signs-only, forced or commentary; prefers explicit dub/CC/SDH then matching region; -1 when none. */
    fun subtitleTrack(tracks: List<BorrowSubtitleTrack>, want: BorrowLanguage): Int {
        val wantCode = VeraSubtitleStart.spoken(want.code)
        if (wantCode.isEmpty()) return -1
        return tracks.indices.filter { i ->
            val t = tracks[i]
            val spoken = VeraSubtitleStart.spoken(t.lang)
            t.supported && !t.commentary && !described(t.label) && !VeraSubtitles.isSigns(t) &&
                (spoken == wantCode || (spoken.isEmpty() && VeraSubtitles.inLanguage(t.copy(lang = null), want.code)))
        }.minByOrNull { i ->
            val t = tracks[i]
            val captionScore = if (VeraSubtitles.isDubCaption(t)) 0 else 4
            val regionScore = when (region(BorrowSpoken(t.lang, t.label, plays = true))) { want.region -> 0; null -> 1; else -> 2 }
            captionScore + regionScore
        } ?: -1
    }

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

        private val hosts = ConcurrentHashMap<String, BorrowPace>()

        /** One for the whole app: another video, or another try, asks the same host */
        fun of(host: String): BorrowPace = hosts.getOrPut(host) { BorrowPace { System.nanoTime() / 1_000_000 } }
    }
}
