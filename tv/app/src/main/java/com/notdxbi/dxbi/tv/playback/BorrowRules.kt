package com.notdxbi.dxbi.tv.playback

import java.util.concurrent.ConcurrentHashMap
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** A language the video doesn't have and another copy says it does (vera/playback/borrow-audio.js) */
data class BorrowLanguage(val name: String, val code: String, val region: String = "")

/** [link]: the page's player link to the stream that has it. [anyway]: there's a sound for this picture, but it can't be told whether
 *  it fits, so the question is whether to play it. */
class BorrowOffer(val language: BorrowLanguage, val link: String, val anyway: Boolean = false)

/** A sound track, as far as choosing one goes */
data class BorrowSpoken(val lang: String?, val label: String?, val plays: Boolean, val commentary: Boolean = false, val channels: Int = 0)

/** A subtitle track in a borrowed copy, as far as choosing a matching full text track goes (`BorrowAudioSpec.lean` section 10). */
data class BorrowTextChoice(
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
data class BorrowFound(
    val opened: Boolean,
    val spoken: Boolean,
    val lengthMs: Long,
    val pieces: Boolean,
    val isMkv: Boolean = false,
    val sequentialOnly: Boolean = false,
    val totalBps: Long = 0L,
)

/** Estimated steady-state request cost of reading one audio track from an opened file */
data class BorrowCost(
    val isMp4: Boolean,
    val estimatedReqPerSec: Double,
    val avgCueGapSec: Double,
    val totalTracks: Int,
    val audioTracks: Int,
    val hasTrueHdNeighbor: Boolean,
    val bitrateBps: Long,
)

/** An opened, fitting copy waiting to be ranked into winner + optional spare */
data class BorrowCandidate<T>(
    val item: T,
    val cost: BorrowCost?,
    val host: String,
    val sameHostAsVideo: Boolean,
    val channels: Int,
    /** [BorrowRules.regionRank] of its track */
    val region: Int = 0,
    /** True when the host only serves one piece at a time (sequential small MKV fallback). */
    val sequentialOnly: Boolean = false,
    /** As long as the video: it most likely fits as it is */
    val sameLength: Boolean = true,
)

/** Result of choosing a winner and optional spare from fitting candidates */
data class BorrowChoice<T>(val winner: T, val spare: T?, val allOverCapFallback: Boolean)

/**
 * What borrowed sound may take of the app's memory (`BorrowAudioSpec.lean`, section 9). As it stands here it's the phone's;
 * [BorrowRules.tvLimits] has a TV's, whose app gets much less.
 */
data class BorrowLimits(
    /** Copies whose index is held while one is chosen: another is only opened once one of them was no good */
    val copiesAtOnce: Int = BorrowRules.MOST_COPIES,
    val mp4IndexBytes: Long = 24L shl 20,
    /** An MKV's list of places, or any other part of its header */
    val mkvPartBytes: Long = 16L shl 20,
    val mp4Samples: Int = 2_000_000,
    /** How much sound is loaded in one go, on top of half as much; null: as on the phone. With it only the chosen track's index is kept. */
    val lotBytes: Long? = null,
    val behindBytes: Long = BorrowTrack.DEFAULT_BEHIND_BYTES,
    /** false: there's no room beside the film, so nothing is offered */
    val room: Boolean = true,
)

/**
 * When the player borrows the sound of another copy, when it plays another copy instead, how often a host may be asked, and
 * what is read next. Pure, as proved in `vera/proofs/BorrowAudioSpec.lean`.
 */
object BorrowRules {
    /** The video stands still for this long at most, waiting for its sound */
    const val STARVED_MS = 10_000L
    /** A host that hasn't answered for this long is left, when there's a spare */
    const val UNREACHABLE_MS = 6_000L
    /** ... once less than this is loaded: what the spare may take to get ready */
    const val SPARE_AHEAD_MS = 20_000L

    /** Mixed in, the video's own sound is heard meanwhile and nothing stands still: without a spare it may take this long to come back */
    const val MIXED_STARVED_MS = 60_000L
    /** It ran out this often within a minute: the spare is better */
    const val FALLS_MOST = 2
    /** Less than this ahead, and nothing came for [THIN_MS]: the spare is turned to while there's still sound to play. And when it ran out for that long. */
    const val LITTLE_MS = 6_000L
    const val THIN_MS = 3_000L

    /** Whether the sound that plays is given up (`givenUp` in the spec) */
    fun givenUp(silentMs: Long, unreachableMs: Long, aheadMs: Long, spare: Boolean, mixed: Boolean = false): Boolean =
        silentMs >= (if (mixed && !spare) MIXED_STARVED_MS else STARVED_MS) || spare && unreachableMs >= UNREACHABLE_MS && aheadMs < SPARE_AHEAD_MS

    /** Whether the spare is tried although the one that plays may go on. When it can't be had, that one stays (`triesSpare`).
     *  [outMs]: since it ran out and the video's own is heard. */
    fun triesSpare(spare: Boolean, mixed: Boolean, falls: Int, thinMs: Long, outMs: Long): Boolean =
        spare && mixed && (falls >= FALLS_MOST || thinMs >= THIN_MS || outMs >= THIN_MS)

    /** Copies whose lengths are this close lined up as they are, every one of 23; of the others half didn't */
    const val CLOSE_MS = 500L
    /** Where they're compared with the video first, one this much longer or shorter is worth a look. Further off it's another cut. */
    const val NEAR_MS = 120_000L
    /** With less sound than this ahead, a low-token link may read the file whole in one answer (a [BorrowStream]) */
    const val FRONT_MS = 15_000L
    /** The last episode's borrowed sound is looked for once this much of the video is there, or after it played this long */
    const val RESUME_BUFFER_MS = 5_000L
    const val RESUME_WAIT_MS = 30_000L
    /** A low-token stream stays open until there's this much when the film has enough buffered */
    const val ENOUGH_MS = FRONT_MS + 5_000L
    /** The player turns to borrowed sound with this much there. A thin film's low-token stream opens again below it. */
    const val READY_MS = 3_500L
    /** A borrowed sound picked again, with [aheadMs] of it there for where the video is */
    fun turnsNow(plays: Boolean, aheadMs: Long): Boolean = plays || aheadMs >= READY_MS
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
    const val MOST_COPIES = 4
    /** Requests to find one copy's index, after its first and before the one that tries several pieces: 4 * (1 + 12 + 1) = 56 for all */
    const val MOST_OPEN_ASKS = 12
    /** Parts of a file looked at on the way there: most come with a request that was made anyway */
    const val MOST_OPEN_STEPS = 40
    const val MAX_REQ_PER_SEC = 1.0

    /** What a TV's borrowed sound can take at its worst: one plays while another language's copies are opened (`tvWorst`) */
    const val TV_SMALL_ROOM = 72L shl 20
    const val TV_ROOM = 160L shl 20
    /** The app itself, without what's counted: an estimate */
    const val TV_APP_BYTES = 20L shl 20

    /**
     * [weak]: a box with little memory (`tvWeak`). [heap]: the most this app may take. [held]: what the film's buffer, its own
     * sound kept aside and the pictures may take of that ([tvHeld]).
     */
    fun tvLimits(weak: Boolean, heap: Long, held: Long): BorrowLimits {
        val small = weak || heap < 384L shl 20
        return BorrowLimits(
            copiesAtOnce = if (small) 2 else MOST_COPIES,
            mp4IndexBytes = 8L shl 20,
            mkvPartBytes = 3L shl 20,
            mp4Samples = if (small) 450_000 else 1_000_000,
            lotBytes = if (small) 8L shl 20 else 16L shl 20,
            behindBytes = BorrowTrack.behindBudgetBytes(weak, heap),
            room = heap - held >= if (small) TV_SMALL_ROOM else TV_ROOM,
        )
    }

    /** [lowRam]: Android calls it a low-memory device, which is what the film's buffer and its kept sound go by. [pictures]: the
     *  screens' picture memory. */
    fun tvHeld(lowRam: Boolean, heap: Long, pictures: Long): Long = veraTvBufferBytes(lowRam, heap).toLong() + pictures + TV_APP_BYTES +
        VeraOwnText.defaultAudioBudget(tv = true, lowRam = lowRam, maxHeapBytes = heap) +
        VeraOwnText.defaultActiveAudioBudget(tv = true, lowRam = lowRam, maxHeapBytes = heap)

    /** Small MKVs on single-piece hosts may be read sequentially up to this total bitrate (5 Mb/s). */
    const val SMALL_MKV_MAX_BPS = 5_000_000L
    /** A file read whole stops with this much sound ahead and goes on below [SEQ_RESUME_MS]: one request for every 15 s of sound */
    const val SEQ_CAP_MS = 30_000L
    const val SEQ_RESUME_MS = 15_000L
    /** With little video loaded, and none gained for this long beside a file read whole, the line isn't enough for both */
    const val FILM_LOSES_MS = 6_000L
    /** Combined film + sequential donor bitrate must stay within 70% of the measured line. */
    const val SEQ_HEADROOM_NUM = 7L
    const val SEQ_HEADROOM_DEN = 10L

    /**
     * (BorrowAudioSpec.lean, section 8) [leftMs]: of the video, from where it is. [loading]: false when its buffer is full or
     * all of it is there. [playedMs]: since it started; a line that never gets far ahead mustn't keep the sound away for good.
     */
    fun mayResume(videoMs: Long, aheadMs: Long, leftMs: Long, loading: Boolean, playing: Boolean, playedMs: Long): Boolean =
        videoMs > 0L && playing && (aheadMs >= minOf(RESUME_BUFFER_MS, leftMs) || !loading || playedMs >= RESUME_WAIT_MS)

    fun sameLength(videoMs: Long, copyMs: Long) = videoMs > 0 && copyMs > 0 && kotlin.math.abs(videoMs - copyMs) <= CLOSE_MS

    fun nearLength(videoMs: Long, copyMs: Long) = videoMs > 0 && copyMs > 0 && kotlin.math.abs(videoMs - copyMs) <= NEAR_MS

    /** [compares]: what plays was compared with the video first ([BorrowProof]) */
    fun lengthFits(compares: Boolean, videoMs: Long, copyMs: Long) = if (compares) nearLength(videoMs, copyMs) else sameLength(videoMs, copyMs)

    /** Ceiling average total file bitrate in bps; 0 when size or duration is unknown. */
    fun totalBitrateBps(sizeBytes: Long, durationMs: Long): Long {
        if (sizeBytes <= 0L || durationMs <= 0L) return 0L
        if (sizeBytes > Long.MAX_VALUE / 8000L) return Long.MAX_VALUE
        val num = sizeBytes * 8000L
        return (num + durationMs - 1L) / durationMs
    }

    /** True when the measured line clearly fits both the film and a sequential donor (total <= 0.70 * line). */
    fun hasSequentialHeadroom(lineBps: Long, filmBps: Long, donorBps: Long): Boolean {
        if (lineBps <= 0L || filmBps <= 0L || donorBps <= 0L || donorBps > SMALL_MKV_MAX_BPS) return false
        if (filmBps > Long.MAX_VALUE / SEQ_HEADROOM_DEN - donorBps || lineBps > Long.MAX_VALUE / SEQ_HEADROOM_DEN) return false
        return (filmBps + donorBps) * SEQ_HEADROOM_DEN <= lineBps * SEQ_HEADROOM_NUM
    }

    /**
     * Whether a file read whole waits (`BorrowAudioSpec.lean` section 8). It brings its picture along, so a film with little
     * loaded gets the line as soon as the sound can play. The gap between stopping and going on keeps the requests few.
     */
    fun seqNextPaused(paused: Boolean, aheadMs: Long, filmBufMs: Long): Boolean {
        val thin = filmBufMs < FILM_LOW_MS
        return aheadMs >= (if (thin) READY_MARGIN_MS else SEQ_CAP_MS) || paused && aheadMs >= (if (thin) READY_MS else SEQ_RESUME_MS)
    }

    fun fits(videoMs: Long, found: BorrowFound, compares: Boolean = false): Boolean =
        found.opened && found.spoken && lengthFits(compares, videoMs, found.lengthMs) &&
            (found.pieces || (found.isMkv && found.sequentialOnly && found.totalBps in 1L..SMALL_MKV_MAX_BPS))

    fun underCap(pieces: Boolean, cost: BorrowCost?, sequentialOnly: Boolean = false): Boolean =
        sequentialOnly || !pieces || cost == null || cost.estimatedReqPerSec <= MAX_REQ_PER_SEC

    fun fitsCost(videoMs: Long, found: BorrowFound, cost: BorrowCost?): Boolean =
        fits(videoMs, found) && underCap(found.pieces, cost, found.sequentialOnly)

    /** Channel ranking: 5.1/7.1 first, then 3+, stereo, mono, unknown */
    fun channelRank(channels: Int): Int = when {
        channels >= 6 -> 0
        channels >= 3 -> 1
        channels == 2 -> 2
        channels == 1 -> 3
        else -> 4
    }

    /** Bucket estimated cost to 0.1 req/s so small noise does not flip host/channel preference */
    fun costBucket(estReqPerSec: Double): Int = kotlin.math.round(estReqPerSec.coerceAtLeast(0.0) * 10.0).toInt()

    private fun overCap(cost: BorrowCost?) = cost != null && cost.estimatedReqPerSec > MAX_REQ_PER_SEC

    private fun <T> rankKey(c: BorrowCandidate<T>) = listOf(
        if (c.sequentialOnly) 1 else 0,
        if (c.region >= 2) 1 else 0,
        if (overCap(c.cost) && !c.sequentialOnly) 1 else 0,
        if (c.sameLength) 0 else 1,
        if (c.cost?.isMp4 == true) 0 else 1,
        c.cost?.let { costBucket(it.estimatedReqPerSec) } ?: 10,
        if (c.sameHostAsVideo) 1 else 0,
        channelRank(c.channels),
    )

    private fun <T> compareCandidates(a: BorrowCandidate<T>, b: BorrowCandidate<T>): Int {
        val ka = rankKey(a)
        val kb = rankKey(b)
        for (i in ka.indices) if (ka[i] != kb[i]) return ka[i] - kb[i]
        val ca = a.cost?.estimatedReqPerSec ?: Double.MAX_VALUE
        val cb = b.cost?.estimatedReqPerSec ?: Double.MAX_VALUE
        return ca.compareTo(cb)
    }

    /**
     * Every multipart copy ranks ahead of any single-piece sequential fallback. Then another region's kind of the language
     * comes last, then one that costs at most a request a second, one as long as the video, MP4 before MKV, the lower tenth of a request, another host
     * than the video's, more channels, the exact cost, and the page's own order. None is left out: a dear one is better than no sound.
     */
    fun <T> rank(candidates: List<BorrowCandidate<T>>): List<BorrowCandidate<T>> =
        candidates.sortedWith { a, b -> compareCandidates(a, b) }

    /** The first is played. The spare is the best one on another service, unless it's sequential-only, dear or another region's and there's one that isn't. */
    fun <T> selectPair(candidates: List<BorrowCandidate<T>>): BorrowChoice<T>? {
        if (candidates.isEmpty()) return null
        val ordered = rank(candidates)
        val winner = ordered.first()
        val winnerKey = sameServiceKey(winner.host)
        val rest = ordered.drop(1)
        val asGood = rest.takeWhile { rankKey(it).take(3) == rankKey(rest.first()).take(3) }
        val spare = asGood.firstOrNull { sameServiceKey(it.host) != winnerKey } ?: rest.firstOrNull()
        return BorrowChoice(winner.item, spare?.item, candidates.all { overCap(it.cost) && !it.sequentialOnly })
    }

    /** Its server can't be reached, or says the file isn't there: it can't be played either. [code]: the last answer's, 0 for none.
     *  One that's busy or slow may still play. */
    fun gone(e: java.io.IOException, code: Int): Boolean = when (e) {
        is java.net.ConnectException, is java.net.NoRouteToHostException, is java.net.UnknownHostException -> true
        else -> code in 400..499 && code != 408 && code != 416 && code != 429
    }

    /**
     * Before it says that a language couldn't be had, it tries once more (`triesAgain` in the proof): a service that has just refused
     * often answers a moment later. [wire]: a copy failed by its connection, not by what's in it. [offered]: the page named any.
     */
    fun triesAgain(round: Int, found: Boolean, byItself: Boolean, link: Boolean, offered: Boolean, wire: Boolean): Boolean =
        round == 0 && !found && (byItself || !link) && (wire || !offered)

    /**
     * Whether a copy's sound can be opened here (`opens` in the proof). [compiled]: there's a decoder for it. [needsSetup]: which takes a
     * setup from the file's header, and [setup]: that's there. [output]: the phone's sound output takes it.
     */
    fun opens(compiled: Boolean, needsSetup: Boolean, setup: Boolean, output: Boolean): Boolean = compiled && (!needsSetup || setup) && output

    /** The player failed with it on, so the film goes on with its own sound (`itsFault` in the proof). [unexpected]: the player doesn't say what failed. */
    fun itsFault(borrowedPlays: Boolean, renderer: Boolean, sound: Boolean, unexpected: Boolean): Boolean = borrowedPlays && (renderer && sound || unexpected)

    /** The sound heard last comes back by itself, unless Vera closed on it: [marked] as playing, and [crashed] since (`comesBack`, `wentDown`) */
    fun comesBack(saved: Boolean, has: Boolean, marked: Boolean, crashed: Boolean): Boolean = saved && !has && !(marked && crashed)

    /** Promoting a spare requires a live 18+ verdict, matching viewer, and permitted destination/filename. */
    fun promoteSpare(stillAllowed: Boolean, viewerMatches: Boolean, hopPermitted: Boolean): Boolean =
        stillAllowed && viewerMatches && hopPermitted

    /**
     * The names of one service are one host: it counts by who asks, not by the name asked. OkHttp's own list of public suffixes
     * says where a service's name begins, also under one that many share (`a.workers.dev`, two homes on `duckdns.org`).
     */
    fun sameServiceKey(host: String): String {
        val h = host.trim().trimEnd('.').lowercase(java.util.Locale.ROOT)
        return "http://$h/".toHttpUrlOrNull()?.topPrivateDomain() ?: h
    }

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

    /** 0: the kind of the language that was asked for, 1: it doesn't say, 2: another one */
    fun regionRank(track: BorrowSpoken, want: BorrowLanguage): Int = when (region(track)) { want.region -> 0; null -> 1; else -> 2 }

    /** The track to borrow, the right kind of the language first, then more channels, then track order; -1 when none */
    fun track(tracks: List<BorrowSpoken>, want: BorrowLanguage): Int =
        tracks.indices.filter { i ->
            val t = tracks[i]
            t.plays && !t.commentary && !described(t.label) && VeraSubtitleStart.spoken(t.lang) == VeraSubtitleStart.spoken(want.code)
        }.minWithOrNull(compareBy(
            { i -> regionRank(tracks[i], want) },
            { i -> channelRank(tracks[i].channels) },
            { it },
        )) ?: -1

    /** The best full text subtitle track in the borrowed copy for [want] (`BorrowAudioSpec.lean` section 10):
     *  never bitmap, signs-only, forced or commentary; prefers explicit dub/CC/SDH then matching region; -1 when none. */
    fun subtitleTrack(tracks: List<BorrowTextChoice>, want: BorrowLanguage): Int {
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
            val regionScore = regionRank(BorrowSpoken(t.lang, t.label, plays = true), want)
            captionScore + regionScore
        } ?: -1
    }

    /** Hide a *From another copy* row while the borrowed audio's standby subtitle slot is active for the same copy and
     *  track, unless that row is itself selected (`BorrowAudioSpec.lean` section 10). */
    fun hideCopyRow(slotActive: Boolean, sameCopy: Boolean, sameTrack: Boolean, rowSelected: Boolean): Boolean =
        slotActive && sameCopy && sameTrack && !rowSelected

    /** On TV, keep a single own audio track when borrowed audio is possible (`BorrowAudioSpec.lean` §9). */
    fun tvRequireMultipleAudio(isTv: Boolean, borrowPossible: Boolean): Boolean = isTv && !borrowPossible

    /** Bounded first MKV read (`BorrowAudioSpec.lean` §4): replaces ~100 serial block-hopping RTTs on startup
     *  without risking film starvation (clock cap 2.5 s + `filmBufMs >= 12.5 s` keeps film >= `FILM_LOW_MS`). */
    const val BURST_MAX_MS = 2_500L
    const val BURST_FILM_MIN_MS = FILM_LOW_MS + BURST_MAX_MS
    const val BURST_MAX_BYTES = 32L shl 20
    const val BURST_MOBILE_MAX_BYTES = 8L shl 20

    fun mayBurst(
        aheadMs: Long,
        filmBufMs: Long,
        burstElapsedMs: Long,
        lineBps: Long,
        donorBps: Long,
        burstDone: Boolean,
    ): Boolean = !burstDone &&
        aheadMs < READY_MARGIN_MS &&
        filmBufMs >= BURST_FILM_MIN_MS &&
        burstElapsedMs < BURST_MAX_MS &&
        lineBps > 0L &&
        donorBps > 0L &&
        donorBps <= lineBps / 3L

    fun burstBytes(cueSpan: Long, lineBps: Long, cap: Long): Long {
        if (cueSpan <= 0L || lineBps <= 0L || cap <= 0L) return 0L
        // Exact integer floor(lineBps * 5 / 32) without overflowing Long, matching BorrowAudioSpec.lean.
        val halfLineOverBurst = (lineBps / 32L) * 5L + ((lineBps % 32L) * 5L) / 32L
        return minOf(cueSpan, halfLineOverBurst, cap)
    }

    /** What `BorrowedAudio.play` does to the player's text track selection (`BorrowAudioSpec.lean` section 10). */
    enum class PlayTextAction { KEEP_SPARE, FALLBACK_SAME_LANG, LEAVE_ALONE }

    fun playTextAction(borrowSubSelected: Boolean, isFailover: Boolean, spareHasSub: Boolean): PlayTextAction = when {
        !borrowSubSelected -> PlayTextAction.LEAVE_ALONE
        isFailover && spareHasSub -> PlayTextAction.KEEP_SPARE
        else -> PlayTextAction.FALLBACK_SAME_LANG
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

/** For how long nothing of a borrowed sound came in with little of it left (`thinNext` in the spec) */
class BorrowThin {
    private var before = 0L
    /** There was enough once. At a start or after a jump there's always little at first. */
    private var had = false
    var ms = 0L
        private set

    fun reset() { before = 0; had = false; ms = 0 }

    /** [filmBufMs]: a film with little loaded holds the sound back on purpose */
    fun look(aheadMs: Long, filmBufMs: Long, tickMs: Long) {
        if (aheadMs >= BorrowRules.LITTLE_MS) had = true
        ms = if (had && aheadMs in 1 until minOf(before, BorrowRules.LITTLE_MS) && filmBufMs >= BorrowRules.FILM_LOW_MS) ms + tickMs else 0
        before = aheadMs
    }
}

/**
 * Whether the film loses to a file read whole beside it: the line was measured before, and can have become slower. It has little
 * video loaded and gains none ([BorrowRules.FILM_LOSES_MS]). `filmStep` in the spec. One thread.
 */
class BorrowFilmWatch {
    private var most = -1L
    private var last = 0L
    private var since = 0L

    fun reset() { most = -1 }

    /** [filmBufMs]: how much video there is, without end when it needs no line */
    fun loses(nowMs: Long, filmBufMs: Long): Boolean {
        if (filmBufMs >= BorrowRules.FILM_LOW_MS) { reset(); return false }
        // (much less than a moment ago: the video jumped, and begins to load anew)
        if (most < 0 || filmBufMs > most || filmBufMs < last - JUMPED_MS) { most = filmBufMs; since = nowMs }
        last = filmBufMs
        return nowMs - since >= BorrowRules.FILM_LOSES_MS
    }

    private companion object { const val JUMPED_MS = 2_000L }
}

/**
 * Whose sound plays (the spec's section 5). Each choice of the viewer is a new turn, and what comes for an older one
 * changes nothing.
 */
class BorrowTurns {
    enum class Sound { OWN, GETTING, BORROWED }
    /** What the viewer is asked about ([BorrowedAudio.offer]): SWITCH: only another stream has it. ASK: it can't be told whether the sound fits. */
    enum class Answer { BORROW, SWITCH, ASK, STAY }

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
            // (the video goes on: the viewer is asked first)
            Answer.SWITCH, Answer.ASK, Answer.STAY -> if (sound == Sound.GETTING) sound = Sound.OWN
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
    fun ask(): Long = ask(0L)

    /** Like [ask], keeping at least [reserve] thousandths untouched for higher-priority callers. */
    @Synchronized
    fun ask(reserve: Long): Long {
        fill()
        val need = reserve + ONE
        if (left < need) return need - left
        left -= ONE
        return 0
    }

    @Synchronized
    fun left(): Long { fill(); return left }

    companion object {
        const val ONE = 1000L
        const val FULL = 150 * ONE
        const val RESERVE = 20 * ONE
        /** What's compared while a sound plays, with enough of that loaded, may use most of the reserve. Loading goes on in one stream then, which
         *  asks for nothing, so there's more again a moment later. Waiting for more than the reserve could be for ever: a second of an MKV's sound can take a request. */
        const val LOW = 5 * ONE
        /** What nobody asked for leaves this much: enough to compare a copy in another language at once, and to load it */
        const val EARLY = 60 * ONE
        /** A stream that is open goes on until there are this many again, or each new one would end it and the next would open another */
        const val ENOUGH = 2 * RESERVE

        private val hosts = ConcurrentHashMap<String, BorrowPace>()

        /** One for the whole app: another video, or another try, asks the same host/service */
        fun of(host: String): BorrowPace = hosts.getOrPut(BorrowRules.sameServiceKey(host)) { BorrowPace { System.nanoTime() / 1_000_000 } }
    }
}
