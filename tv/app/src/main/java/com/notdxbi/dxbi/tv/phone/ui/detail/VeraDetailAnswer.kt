package com.notdxbi.dxbi.tv.phone.ui.detail

import com.notdxbi.dxbi.tv.phone.Load

/**
 * When a title page says "Couldn't reach your addons" (main quest phase 3, #24) instead of a dead Play pill.
 * Mirrors `vera/proofs/DetailAnswerSpec.lean` (`VeraDetailAnswerTest` checks the same theorems).
 *
 * The page asks two sources: Stremio's core ([core]) and Vera's own addon fetch ([own], null while it is asking).
 * Either one answering hides the block. Both failing shows it at once; one failing shows it once the page has
 * waited [WAIT_MS] (since it opened, or since Try again) with nothing else answering. Try again asks Vera's fetch
 * again, so the core's old failure alone can't bring the block straight back.
 */
object DetailAnswer {
    /** The same give-up wait as Home's failure state */
    const val WAIT_MS = com.notdxbi.dxbi.tv.phone.ui.home.HomeFailure.WAIT_MS

    enum class Src { Asking, Ready, Failed }
    enum class Second { PlayDownloaded, Downloads }

    fun src(l: Load?): Src = when (l) {
        Load.Ready -> Src.Ready
        Load.Err -> Src.Failed
        else -> Src.Asking
    }

    fun shows(core: Src, own: Src, waited: Boolean): Boolean =
        !(core == Src.Ready || own == Src.Ready) &&
            ((core == Src.Failed && own == Src.Failed) || (waited && (core == Src.Failed || own == Src.Failed)))

    /**
     * After Try again the page holds its failure layout (hero only, the block faded out, no Play pill or action row)
     * until the new answer is known: either source ready, both failed again after being asked afresh ([fresh]: a
     * source has left its old failure since Try again), or the wait over.
     */
    fun retryHolds(core: Src, own: Src, fresh: Boolean, waited: Boolean): Boolean =
        !(core == Src.Ready || own == Src.Ready) && !waited && !(fresh && core == Src.Failed && own == Src.Failed)

    /** The page draws its failure layout: the block's answer, or a retry still in flight */
    fun failLayout(core: Src, own: Src, retrying: Boolean, fresh: Boolean, waited: Boolean): Boolean =
        shows(core, own, waited) || (retrying && retryHolds(core, own, fresh, waited))

    /**
     * Opening a title asks for its details unless they're in place: the [same] title's, answered, and not [stale]
     * (saved on an earlier visit, when the newer answer never came)
     */
    fun asks(same: Boolean, stale: Boolean, own: Src): Boolean = !same || stale || own != Src.Ready

    /** The second button under Try again: the saved copy when this title is on the phone, else Downloads */
    fun second(savedHere: Boolean): Second = if (savedHere) Second.PlayDownloaded else Second.Downloads
}

/** The four circles under Play (main quest phase 3, D7): the same for films and series, in this order */
internal enum class DetailAction { MyList, Download, Streams, More }

internal object DetailActions {
    val row: List<DetailAction> = listOf(DetailAction.MyList, DetailAction.Download, DetailAction.Streams, DetailAction.More)

    /** At most this many circles in the row (DESIGN.md: the rest go under More) */
    const val MAX = 4

    /** Above this font scale the four 97 dp slots can't hold "In My List", so the row scrolls sideways instead */
    const val SCROLL_FONT_SCALE = 1.5f
}

/** The More sheet's rows, top to bottom (D7: Watched moved here, first, directly above Your rating) */
internal enum class MoreRow { Watched, Rating, Reviews, AllowKids, InfoCredits, Share, Hide }

internal object MoreSheetRows {
    fun rows(hasRating: Boolean, canAllow: Boolean, hasVera: Boolean): List<MoreRow> = buildList {
        add(MoreRow.Watched)
        if (hasRating) add(MoreRow.Rating)
        add(MoreRow.Reviews)
        if (canAllow) add(MoreRow.AllowKids)
        add(MoreRow.InfoCredits)
        add(MoreRow.Share)
        if (hasVera) add(MoreRow.Hide)
    }

    fun watchedLabel(watched: Boolean): String = if (watched) "Mark as not watched" else "Mark as watched"

    /**
     * The sheet's groups (main quest phase 4, D6): what you did with it (Mark as watched, Your rating), about it
     * (Reviews, Allow for kids, Info & Credits, Share), and Hide from lists. A divider sits only between groups.
     */
    fun group(row: MoreRow): Int = when (row) {
        MoreRow.Watched, MoreRow.Rating -> 0
        MoreRow.Reviews, MoreRow.AllowKids, MoreRow.InfoCredits, MoreRow.Share -> 1
        MoreRow.Hide -> 2
    }

    /** Whether [rows]' row [i] starts a new group, so a divider goes over it */
    fun dividerBefore(rows: List<MoreRow>, i: Int): Boolean = i > 0 && group(rows[i]) != group(rows[i - 1])

    /** The meta line under the sheet's title: "Film · 2003 · 2h 5m" (what's missing is left out) */
    fun meta(type: String, year: String?, runtime: String?): String = listOfNotNull(
        when (type) { "movie" -> "Film"; "series" -> "Series"; else -> null },
        year?.ifBlank { null },
        runtime?.ifBlank { null }?.let { com.notdxbi.dxbi.tv.phone.ui.shortRuntime(it) },
    ).joinToString(" · ")
}

/**
 * When the hero's rating logos replace their placeholder tiles (D9): all at once, when every source has answered
 * (the about call and the reviews call), or after [WAIT_MS], whichever comes first. Once shown they stay shown.
 */
internal object RatingsReveal {
    const val WAIT_MS = com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion.Dur.RatingsWait.toLong()

    fun revealed(aboutAnswered: Boolean, scoresAnswered: Boolean, elapsedMs: Long): Boolean =
        (aboutAnswered && scoresAnswered) || elapsedMs >= WAIT_MS
}

/**
 * Tracks the active playback-curtain cover token on DetailScreen so each cover attempt can trigger
 * auto-play at most once and a superseded attempt's late answer can never start a second playback.
 */
internal class DetailPlayGate {
    var activeCover: Int = 0
        private set
    private var playedCover: Int = 0

    fun begin(cover: Int) {
        activeCover = cover
        if (cover == 0) playedCover = 0
    }

    fun cancel() {
        activeCover = 0
        playedCover = 0
    }

    /** Returns true once for the active [cover]; false for stale covers or duplicate triggers. */
    fun claim(cover: Int): Boolean {
        if (cover <= 0 || cover != activeCover || cover == playedCover) return false
        playedCover = cover
        return true
    }
}

/** Runs a title-page failure retry fade while guaranteeing [setLeaving] resets even if cancelled mid-fade. */
internal suspend fun runDetailFailedRetry(
    setLeaving: (Boolean) -> Unit,
    fadeOut: suspend () -> Unit,
    onRetry: () -> Unit,
) {
    setLeaving(true)
    try {
        fadeOut()
        onRetry()
    } finally {
        setLeaving(false)
    }
}
