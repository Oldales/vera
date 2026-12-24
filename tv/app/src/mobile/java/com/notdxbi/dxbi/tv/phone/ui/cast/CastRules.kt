package com.notdxbi.dxbi.tv.phone.ui.cast

import com.notdxbi.dxbi.tv.playback.CastNext
import com.notdxbi.dxbi.tv.playback.CastPending
import com.notdxbi.dxbi.tv.playback.CastSkip
import com.notdxbi.dxbi.tv.playback.CastSubtitle
import com.notdxbi.dxbi.tv.playback.CastTransition
import com.notdxbi.dxbi.tv.playback.CastUiState
import com.notdxbi.dxbi.tv.playback.VeraSubtitleInfo
import com.notdxbi.dxbi.tv.playback.VeraSubtitles
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.math.roundToLong

/** What the cast screen is about at the moment. All but [NORMAL] cover the picture with words and rest the controls. */
internal enum class CastStage {
    /** Nothing is cast */
    NONE,
    NORMAL, STARTING, RECONNECTING, LOOKING, STILL_LOOKING, FAILED;

    val covers get() = this != NONE && this != NORMAL
}

/** What a button over the picture does */
internal enum class CastAsk { CANCEL_START, CANCEL_LOOKING, RETRY, SWITCH_STREAM }

/** The words over the picture in a [CastStage] that covers it. [failed]: an error's mark instead of the turning arc. */
internal data class CastWords(val title: String, val sub: String = "", val asks: List<CastAsk> = emptyList(), val failed: Boolean = false)

/** The small line under the title: something about the cast that doesn't stop it */
internal enum class CastLine(val words: String, val warns: Boolean = false, val turns: Boolean = false) {
    SUBTITLES_FAILED("Subtitles couldn't load", warns = true),
    SUBTITLES("Updating subtitles…", turns = true),
    SOUND("Changing the sound…", turns = true),
    CONTROLS_ONLY("Controls only. Progress isn't saved."),
    CHECKING("Checking the TV…", turns = true),
    BUFFERING("Loading…", turns = true),
}

/** The pill over the picture: past a part of the video, or on to the next episode */
internal sealed interface CastSkipOffer {
    val words: String

    data class Past(override val words: String, val toMs: Long) : CastSkipOffer
    data object Next : CastSkipOffer { override val words = "Next episode" }
}

/** A piece of the seek bar, both in 0..1 of it. [marked]: an intro, a recap or the credits. */
internal data class CastPiece(val from: Float, val to: Float, val marked: Boolean)

/** A subtitle in a list, or Off ([url] null) */
internal data class CastSubtitleRow(val url: String?, val name: String, val detail: String, val best: Boolean, val picked: Boolean)

/** What the viewer picked for the cast [ask] ([CastPending.ask]); null: off */
internal data class CastPicked(val ask: Int, val url: String?)

/** What the cast screen, its sheets and the bar over the tabs say about a [CastUiState]. No Android in it. */
internal object CastRules {
    private const val DOT = " · "
    /** A press of − or + on Timing */
    const val TIMING_STEP_MS = 250L
    const val JUMP_MS = 10_000L
    /** A cut in the seek bar closer than this to the one before is left out: the piece would be a dot */
    const val PIECE_MIN_DP = 8f
    /** Letting go at the very end would end the video */
    private const val END_GAP_MS = 1_000L
    /** How long the TV may take to say it did what a finger asked before a bar goes back to what the TV says */
    const val HELD_MS = 3_000L

    val SIZES = listOf(.8f to "S", 1f to "M", 1.3f to "L", 1.6f to "XL")
    val SPEEDS = listOf(.5, .75, 1.0, 1.25, 1.5, 1.75, 2.0)
    /** How far down the picture subtitles are, in percent of its height; null: where the file says */
    val HEIGHTS = listOf(null to "Standard", 95 to "Bottom", 88 to "A little higher", 80 to "Higher", 8 to "Top")

    fun stage(s: CastUiState): CastStage {
        val step = s.transition?.step
        return when {
            s.connection == CastUiState.Connection.RECONNECTING -> CastStage.RECONNECTING
            step == CastTransition.Step.FAILED -> CastStage.FAILED
            step == CastTransition.Step.STILL_LOOKING -> CastStage.STILL_LOOKING
            step == CastTransition.Step.LOOKING -> CastStage.LOOKING
            s.playback == CastUiState.Playback.STARTING -> CastStage.STARTING
            s.playback != CastUiState.Playback.NOTHING -> CastStage.NORMAL
            s.error != null -> CastStage.FAILED
            else -> CastStage.NONE
        }
    }

    fun tv(name: String?) = name?.trim()?.takeIf { it.isNotEmpty() } ?: "your TV"

    /** The words over the picture; null: none, it shows */
    fun words(s: CastUiState): CastWords? {
        val tv = tv(s.deviceName)
        return when (val stage = stage(s)) {
            CastStage.NONE, CastStage.NORMAL -> null
            CastStage.STARTING -> CastWords("Starting on $tv…", if (s.throughPhone) "Preparing the video…" else "", listOf(CastAsk.CANCEL_START))
            CastStage.RECONNECTING -> CastWords("Reconnecting to $tv…", "Keep your phone on the Wi-Fi")
            CastStage.LOOKING, CastStage.STILL_LOOKING -> CastWords(
                when (s.transition?.kind) {
                    CastTransition.Kind.NEXT -> "Looking for ${nextCode(s.next) ?: "the next episode"}…"
                    CastTransition.Kind.SPARE -> "Trying another stream…"
                    else -> "Switching stream…"
                },
                if (stage == CastStage.STILL_LOOKING) "This is taking longer than usual" else "",
                listOf(CastAsk.CANCEL_LOOKING),
            )
            CastStage.FAILED -> CastWords(
                if (s.transition?.kind == CastTransition.Kind.NEXT) "Couldn't play ${nextCode(s.next) ?: "the next episode"}" else "Couldn't play on $tv",
                s.transition?.error ?: s.error ?: "The TV couldn't load this stream.",
                listOfNotNull(CastAsk.RETRY, CastAsk.SWITCH_STREAM.takeIf { switches(s) }),
                failed = true,
            )
        }
    }

    /** After a failure: another stream of the video it was. (Not for a next episode: the ones there are belong to the one before.) */
    private fun switches(s: CastUiState) = s.streams.size > 1 && s.transition?.kind != CastTransition.Kind.NEXT

    /** Whether [page] of the sheet has anything to do. The buttons that open it rest otherwise, and an open one closes. */
    fun allows(page: CastPage, s: CastUiState): Boolean = when {
        page == CastPage.DEVICE -> true
        stage(s) == CastStage.FAILED -> page == CastPage.STREAMS && switches(s)
        stage(s) != CastStage.NORMAL || s.controlsOnly -> false
        page == CastPage.SPEED -> s.speedSupported
        page == CastPage.NEXT -> s.next != null
        else -> true
    }

    fun line(s: CastUiState): CastLine? = when {
        stage(s) != CastStage.NORMAL -> null
        s.subtitlesFailed -> CastLine.SUBTITLES_FAILED
        s.changingSubtitles -> CastLine.SUBTITLES
        s.changingAudio -> CastLine.SOUND
        s.controlsOnly -> CastLine.CONTROLS_ONLY
        s.checking -> CastLine.CHECKING
        s.playback == CastUiState.Playback.BUFFERING -> CastLine.BUFFERING
        else -> null
    }

    /** How long a [line] waits before it shows: one that is mostly over at once would only flash */
    fun lineWaitMs(line: CastLine?): Long = when (line) {
        CastLine.CHECKING -> 400L
        CastLine.BUFFERING -> 1_500L
        else -> 0L
    }

    /** Paused, as the buttons show it: what plays on again by itself (buffering, starting) isn't */
    fun paused(s: CastUiState) = s.playback == CastUiState.Playback.PAUSED

    // ---- time ----

    fun clock(ms: Long): String {
        val s = ms.coerceAtLeast(0) / 1000
        return if (s >= 3600) "%d:%02d:%02d".format(s / 3600, s / 60 % 60, s % 60) else "%d:%02d".format(s / 60, s % 60)
    }

    /** The clock on the wall when the video is over */
    fun endsAtMs(wallMs: Long, positionMs: Long, durationMs: Long, speed: Double): Long =
        wallMs + ((durationMs - positionMs).coerceAtLeast(0) / speed.coerceAtLeast(.1)).toLong()

    /** Between the two times over the seek bar. [ends]: a moment as the phone writes it ("9:48 PM"). */
    fun middle(s: CastUiState, positionMs: Long, wallMs: Long, ends: (Long) -> String): String = when (stage(s)) {
        CastStage.NONE -> ""
        CastStage.STARTING -> "Starting…"
        CastStage.RECONNECTING -> "Reconnecting…"
        CastStage.LOOKING, CastStage.STILL_LOOKING -> if (s.transition?.kind == CastTransition.Kind.NEXT) "Up next" else "Switching…"
        CastStage.FAILED -> "Stopped"
        CastStage.NORMAL -> when {
            paused(s) -> "Paused"
            s.durationMs <= 0 -> ""
            else -> listOfNotNull(
                skipAt(s, positionMs)?.let { partName(it.type) },
                // (to the nearest minute: the phone's own words leave the seconds out)
                "ends " + ends(endsAtMs(wallMs, positionMs, s.durationMs, s.speed) + 30_000),
            ).joinToString(DOT)
        }
    }

    /** For TalkBack: "14 minutes 22 seconds of 48 minutes 10 seconds" */
    fun spoken(positionMs: Long, durationMs: Long): String =
        if (durationMs > 0) "${spoken(positionMs)} of ${spoken(durationMs)}" else spoken(positionMs)

    private fun spoken(ms: Long): String {
        val s = ms.coerceAtLeast(0) / 1000
        fun part(n: Long, name: String) = if (n == 0L) null else "$n $name" + if (n == 1L) "" else "s"
        return listOfNotNull(part(s / 3600, "hour"), part(s / 60 % 60, "minute"), part(s % 60, "second")).joinToString(" ").ifEmpty { "0 seconds" }
    }

    // ---- the seek bar ----

    fun fraction(positionMs: Long, durationMs: Long): Float =
        if (durationMs <= 0) 0f else (positionMs.toDouble() / durationMs).toFloat().coerceIn(0f, 1f)

    /** Where a finger that let go at [fraction] of the bar puts the video */
    fun landing(fraction: Float, durationMs: Long): Long =
        (fraction.coerceIn(0f, 1f).toDouble() * durationMs).roundToLong().coerceIn(0L, (durationMs - END_GAP_MS).coerceAtLeast(0L))

    /** How long a finger that let go at [landingMs] keeps the bar there: until the video is there too, and never for good */
    fun holdMs(landingMs: Long, positionMs: Long): Long = if (abs(positionMs - landingMs) <= 1_500) 0L else HELD_MS

    fun jump(positionMs: Long, byMs: Long, durationMs: Long): Long =
        (positionMs + byMs).coerceIn(0L, if (durationMs > 0) maxOf(durationMs - END_GAP_MS, 0L) else Long.MAX_VALUE)

    /** The seek bar cut where an intro, a recap and the credits begin and end */
    fun pieces(s: CastUiState, barDp: Float): List<CastPiece> {
        val length = s.durationMs
        if (length <= 0) return listOf(CastPiece(0f, 1f, false))
        val parts = s.skips.map { it.startMs.toFloat() / length to it.endMs.toFloat() / length } +
            listOfNotNull(s.creditsAtMs?.takeIf { at -> s.skips.none { it.type == "credits" && abs(it.startMs - at) < 1_000 } }?.let { it.toFloat() / length to 1f })
        val least = if (barDp > 0f) PIECE_MIN_DP / barDp else 0f
        val cuts = mutableListOf(0f)
        parts.flatMap { listOf(it.first, it.second) }.sorted().forEach { if (it - cuts.last() >= least && 1f - it >= least) cuts += it }
        cuts += 1f
        return cuts.zipWithNext { a, b -> CastPiece(a, b, parts.any { (a + b) / 2 in it.first..it.second }) }
    }

    // ---- skipping ----

    private fun skipAt(s: CastUiState, positionMs: Long): CastSkip? = s.skips.firstOrNull { positionMs >= it.startMs && positionMs < it.endMs }

    private fun partName(type: String): String? = when (type) {
        "intro" -> "Intro"
        "recap" -> "Recap"
        "credits" -> "Credits"
        else -> null
    }

    /** What the pill over the picture offers at [positionMs]; null: nothing */
    fun offer(s: CastUiState, positionMs: Long): CastSkipOffer? {
        if (stage(s) != CastStage.NORMAL || s.controlsOnly) return null
        val credits = s.creditsAtMs?.let { positionMs >= it } == true
        val skip = skipAt(s, positionMs)
        return when {
            (credits || skip?.type == "credits") && s.next != null -> CastSkipOffer.Next
            // (a part's last second: the pill would go as it's tapped)
            skip == null || skip.endMs - positionMs < 1_000 -> null
            skip.type == "intro" -> CastSkipOffer.Past("Skip intro", skip.endMs)
            skip.type == "recap" -> CastSkipOffer.Past("Skip recap", skip.endMs)
            // (credits up to the very end: there is nothing after them)
            s.durationMs > 0 && skip.endMs >= s.durationMs - 2_000 -> null
            else -> CastSkipOffer.Past("Skip outro", skip.endMs)
        }
    }

    // ---- titles ----

    private val EPISODE = Regex("^S(\\d+)\\s*(?:·\\s*)?E(\\d+)(?:\\s*·\\s*(.*))?$", RegexOption.DOT_MATCHES_ALL)

    /** "S1 E3 · Low Tide", as the page writes it, as the design does: "S1 · E3 · Low Tide" */
    fun episode(said: String): String {
        val (season, episode, name) = EPISODE.find(said.trim())?.destructured ?: return said.trim()
        return listOf("S$season", "E$episode", name.trim()).filter { it.isNotEmpty() }.joinToString(DOT)
    }

    /** Only which one it is: "S1 · E3"; null when that isn't said */
    fun code(said: String): String? = EPISODE.find(said.trim())?.let { "S${it.groupValues[1]}$DOT" + "E${it.groupValues[2]}" }

    fun nextCode(next: CastNext?): String? = next?.episode?.trim()?.takeIf { it.isNotEmpty() }?.let { code(it) ?: it }

    /** "S1 · E4 · High Water" */
    fun nextTitle(next: CastNext): String = listOfNotNull(nextCode(next), next.title.trim().takeIf { it.isNotEmpty() }).joinToString(DOT)

    /** Never empty: a video that isn't Vera's can come without a title */
    fun title(s: CastUiState): String = named(s) ?: "Playing on ${tv(s.deviceName)}"

    private fun named(s: CastUiState): String? = s.title?.title?.trim()?.takeIf { it.isNotEmpty() }

    /** For TalkBack: what a tap on the bar over the tabs does */
    fun opens(s: CastUiState): String = named(s)?.let { "Open cast controls for $it" } ?: "Open cast controls. ${title(s)}"

    /** Under the name of the TV: "Connected · The Glass Harbor" */
    fun connection(s: CastUiState): String =
        listOfNotNull(if (s.connection == CastUiState.Connection.RECONNECTING) "Reconnecting" else "Connected", named(s)).joinToString(DOT)

    /** Under the title: the episode, or what there is to say about a film */
    fun under(s: CastUiState): String = s.title?.let { episode(it.episode).ifEmpty { it.facts } }.orEmpty()

    // ---- the bar over the tabs ----

    fun barLine(s: CastUiState, positionMs: Long): String {
        val tv = tv(s.deviceName)
        return when (stage(s)) {
            CastStage.NONE -> ""
            CastStage.STARTING -> "Starting on $tv…"
            CastStage.RECONNECTING -> "Reconnecting to $tv…"
            CastStage.LOOKING, CastStage.STILL_LOOKING, CastStage.FAILED -> words(s)?.title.orEmpty()
            CastStage.NORMAL ->
                if (paused(s)) "Paused$DOT$tv"
                else tv + DOT + (s.title?.let { code(it.episode) } ?: clock(positionMs))
        }
    }

    /** Whether there is anything for the bar and the screen to show */
    fun shows(s: CastUiState) = stage(s).let { it != CastStage.NONE && (it != CastStage.FAILED || s.title != null || s.transition != null) }

    // ---- subtitles ----

    private class Info(val sub: CastSubtitle) : VeraSubtitleInfo {
        override val lang get() = sub.language
        override val label get() = sub.name
        override val source get() = sub.source
        override val forced get() = false
    }

    /** Its name and what's under it. Without a detail of its own a subtitle is named by its language, as in the player. */
    private fun row(sub: CastSubtitle, number: String, best: String?, chosen: String?): CastSubtitleRow {
        val own = sub.detail.isNotBlank()
        return CastSubtitleRow(
            url = sub.url,
            name = (if (own && sub.name.isNotBlank()) sub.name.trim() else VeraSubtitles.label(sub.language, sub.name)) + number,
            detail = if (own) sub.detail else VeraSubtitles.detail(sub.language, sub.name, sub.source),
            best = sub.url == best,
            picked = sub.url == chosen,
        )
    }

    private fun langs(all: List<CastSubtitle>, best: String?, chosen: String?): List<String> = VeraSubtitles.preferredLanguages(
        all.firstOrNull { it.url == best }?.language, all.firstOrNull { it.url == chosen }?.language, all.firstOrNull()?.language,
    )

    /**
     * Every one of them by language: the best one's language first, then that of the one chosen when the list opened ([first]:
     * a tap doesn't move the languages), then by name.
     */
    fun byLanguage(all: List<CastSubtitle>, best: String?, chosen: String?, first: String? = chosen): List<Pair<String, List<CastSubtitleRow>>> {
        // (numbered as they came: more of them, or a better one, change nobody's name)
        val seen = HashMap<String, Int>()
        val rows = all.associate { sub ->
            val row = row(sub, "", best, chosen)
            val n = (seen[row.name] ?: 0) + 1
            seen[row.name] = n
            sub.url to if (n > 1) row.copy(name = "${row.name} #$n") else row
        }
        return VeraSubtitles.byLanguage(all.map(::Info), langs(all, best, first)).map { (language, its) ->
            language to its.map { (info, _) -> rows.getValue(info.sub.url) }.sortedByDescending { it.best }
        }
    }

    /**
     * The few on the sheet's first page: the best one, then the chosen one, then one more to try in the same language, and
     * Off. The rest are under All subtitles. [shown]: the rows there already. They keep their places, whatever is tapped or comes
     * in later: one that has to be there and isn't takes the place of one that doesn't.
     */
    fun top(all: List<CastSubtitle>, best: String?, chosen: String?, shown: List<CastSubtitleRow> = emptyList()): List<CastSubtitleRow> {
        val rows = byLanguage(all, best, chosen).flatMap { it.second }
        val needed = listOfNotNull(rows.firstOrNull { it.best }, rows.firstOrNull { it.picked }).distinct()
        val places = shown.mapNotNullTo(ArrayList()) { old -> rows.firstOrNull { it.url == old.url } }
        for (row in needed) if (row !in places) {
            if (places.size < TOP) places += row else places[places.indexOfLast { it !in needed }] = row
        }
        places += rows.filter { it !in places }.take((TOP - places.size).coerceAtLeast(0))
        return places + CastSubtitleRow(null, "Off", "", best = false, picked = chosen == null)
    }

    private const val TOP = 2

    /** The subtitle picked before a cast: the best one, also when that comes in later, until the viewer picked one for this cast */
    fun picked(p: CastPending, own: CastPicked?): String? = if (own?.ask == p.ask) own.url else p.best

    /** Under the heading of the subtitles asked for before a cast */
    fun pendingLine(p: CastPending): String = listOf(p.title.title, episode(p.title.episode)).filter { it.isNotEmpty() }.joinToString(DOT)

    /** "-0.25 s", "+1.50 s", "0.00 s" */
    fun timing(offsetMs: Long): String = (if (offsetMs == 0L) "%.2f s" else "%+.2f s").format(offsetMs / 1000.0)

    fun speed(speed: Double): String = if (abs(speed - 1.0) < .01) "Normal" else (speed * 100).roundToInt().let {
        val whole = it / 100
        val rest = "%02d".format(it % 100).trimEnd('0')
        if (rest.isEmpty()) "${whole}x" else "$whole.${rest}x"
    }

    fun height(linePercent: Int?): String =
        (HEIGHTS.firstOrNull { it.first == linePercent } ?: HEIGHTS.filter { it.first != null }.minBy { abs(it.first!! - (linePercent ?: 0)) }).second

    fun percent(volume: Double?, muted: Boolean): String = when {
        volume == null -> ""
        muted -> "0%"
        else -> "${(volume.coerceIn(0.0, 1.0) * 100).roundToInt()}%"
    }
}
