package com.notdxbi.dxbi.tv

import android.widget.TextView
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import com.notdxbi.dxbi.tv.playback.VeraSoundListener
import com.notdxbi.dxbi.tv.playback.VeraSubtitleFile
import com.notdxbi.dxbi.tv.playback.VeraSubtitleLead
import org.json.JSONArray
import org.json.JSONObject

// Where dx.bi for phones (the `mobile` flavor) joins dx.bi TV's code. Each flavor has its own `Phone`
// object: dx.bi TV's (src/tv) does nothing, so dx.bi TV runs as it always has, unless BuildConfig.NATIVE_TV gives it
// native screens; the phone app's (src/mobile) adds its native screens and its player's extras through these.

/** What the phone app's part of the player can ask of [PlayerActivity] */
data class Segment(
    val type: String,
    val start: Double,
    val end: Double,
)

/** Where skip times came from: higher [rank] always beats lower, regardless of arrival order (ChaptersSpec.lean). */
enum class VeraSkipSource(val rank: Int) {
    CHAPTERS(1),
    STREMIO(2),
    PRIMARY(3),
}

/**
 * Vera: skip times merged by [VeraSkipSource] rank: per part (intro, recap, credits), higher rank always replaces
 * lower and equal rank keeps the first source that arrived. Returns the new list and the parts taken from [incoming];
 * null when nothing changes.
 */
internal fun veraMergeSkips(
    have: List<Segment>,
    sources: Map<String, VeraSkipSource>,
    incoming: List<Segment>,
    source: VeraSkipSource,
): Pair<List<Segment>, Set<String>>? {
    val allowed = setOf("intro", "recap", "credits")
    val haveTypes = have.mapTo(HashSet()) { it.type }
    val more = ArrayList<Segment>()
    val seenIncoming = HashSet<String>()
    for (seg in incoming) {
        if (seg.type !in allowed || !seenIncoming.add(seg.type)) continue
        val curRank = sources[seg.type]?.rank ?: if (seg.type in haveTypes) VeraSkipSource.PRIMARY.rank else 0
        if (source.rank > curRank) more += seg
    }
    if (more.isEmpty()) return null
    val types = more.mapTo(HashSet()) { it.type }
    return (have.filter { it.type !in types } + more).sortedBy { it.start } to types
}

/** Vera: where the credits start, seconds, for Up Next and "watched"; 0 when not known, or only from a chapter's name (ChaptersSpec.lean) */
internal fun veraCreditsStart(segments: List<Segment>, sources: Map<String, VeraSkipSource>, durationMs: Long): Double =
    if (sources["credits"] == VeraSkipSource.CHAPTERS) 0.0
    else veraValidSegments(segments, durationMs).filter { it.type == "credits" && it.start > 0.0 }.minOfOrNull { it.start } ?: 0.0

/**
 * Vera: whether a part of this [type] is skipped by itself ([mode]: Settings → Skip automatically). Skipping one that [runsToEnd]
 * closes the video as watched: for that it has to be [armed] (played from before it), and never on a chapter's name alone (ChaptersSpec.lean).
 */
internal fun veraAutoSkips(mode: String, type: String, source: VeraSkipSource?, runsToEnd: Boolean, armed: Boolean): Boolean =
    (mode == "all" || (mode == "intro" && type != "credits")) && (!runsToEnd || (armed && source != VeraSkipSource.CHAPTERS))

/**
 * Vera: skip times that came after the player opened, merged in: per part (intro, recap, credits) the first times
 * it got stay, except Stremio's skip gaps ([gapTypes], the parts that came [fromGaps]), which TheIntroDB's or
 * AniSkip's replace whenever they answer (VeraSkipGaps.kt's order). The new list and the parts it took from
 * [incoming]; null when nothing changes.
 */
internal fun veraMergeSkips(have: List<Segment>, gapTypes: Set<String>, incoming: List<Segment>, fromGaps: Boolean): Pair<List<Segment>, Set<String>>? {
    val sources = have.associate { it.type to if (it.type in gapTypes) VeraSkipSource.STREMIO else VeraSkipSource.PRIMARY }
    val source = if (fromGaps) VeraSkipSource.STREMIO else VeraSkipSource.PRIMARY
    return veraMergeSkips(have, sources, incoming, source)
}

/**
 * Vera: where a credits time can be, as a share of the video (`VERA_CREDITS_FROM` in vera/core/episodes.js). With two episodes in one
 * file, the first one's own credits are at about half of it: they're not the file's (PlayerControlsSpec.lean: first_of_two_never_counts).
 */
internal const val VERA_CREDITS_FROM = 0.6

/**
 * Vera (REV 131): sanity-checks a skip segment against the media's known duration so bogus markers
 * (e.g. end-of-file outro gaps, open-ended intros, >40% intros, credits before [VERA_CREDITS_FROM]) never drive UI or handoff.
 */
internal fun veraValidSegment(seg: Segment, durationMs: Long): Boolean {
    if (durationMs <= 0L) return false
    val durSec = durationMs / 1000.0
    if (!seg.start.isFinite() || seg.start < 0.0 || seg.start >= durSec) return false
    if (!seg.end.isFinite()) return false
    if (seg.end >= 0.0 && seg.end <= seg.start + 1.0) return false
    if (seg.type == "intro" || seg.type == "recap") {
        if (seg.end < 0.0 || seg.end >= durSec - 5.0 || (seg.end - seg.start) > durSec * 0.40) return false
    } else if (seg.type == "credits" || seg.type == "preview") {
        if (seg.start <= durSec * VERA_CREDITS_FROM || seg.start > durSec - 5.0) return false
    }
    return true
}

internal fun veraValidSegments(list: List<Segment>, durationMs: Long): List<Segment> =
    if (durationMs <= 0L) emptyList() else list.filter { veraValidSegment(it, durationMs) }

/**
 * Vera (REV 140): a download closed in its credits, or in the 10 s before them, counts as finished, as the page's
 * veraFinished does (dxbi-tv.js): a credits time only past [VERA_CREDITS_FROM] and 5 s or more before the end (REV 131),
 * the slack at most 2% of the video and the close past half way (a short clip isn't watched at its start).
 */
internal fun veraClosedInCredits(positionMs: Long, durationMs: Long, creditsAtSec: Double): Boolean {
    if (positionMs <= 0L || durationMs <= 0L || !(creditsAtSec > 0.0) || !creditsAtSec.isFinite()) return false
    val c = creditsAtSec * 1000.0
    return c > durationMs * VERA_CREDITS_FROM && c <= durationMs - 5000.0 && positionMs > durationMs * 0.5 &&
        positionMs >= c - minOf(10_000.0, durationMs * 0.02)
}

/**
 * Vera: whether the Up next card has the screen to itself. It's only shown, and its countdown only runs, while this is
 * true: hidden, it would start the next episode with nobody warned (PlayerControlsSpec.lean: showUpNextCard, tickUpNext).
 */
internal fun veraUpNextCanShow(controlsVisible: Boolean, locked: Boolean, sheetOpen: Boolean, guideOpen: Boolean): Boolean =
    !controlsVisible && !locked && !sheetOpen && !guideOpen

/**
 * Vera: where the Up Next card comes, in ms; null: no card. [online]: the credits' start by what was looked up, [heard]: by the ending this
 * episode shares with another (`EndingTune`), which only counts when nothing was looked up (EndingTuneSpec.lean: cardAt). 10 s into
 * the credits, with time for the countdown before the end; else [cardMs] before it, the viewer's setting (0: no card).
 */
internal fun veraUpNextAt(online: Long?, heard: Long?, durationMs: Long, cardMs: Long, countdownSec: Int, speed: Float): Long? {
    fun inCredits(at: Long) = minOf(at + 10_000, maxOf(at, durationMs - (countdownSec + 2) * 1000L))
    if (online != null) return inCredits(online)
    val win = veraUpNextCardWindowMs(durationMs, cardMs, (countdownSec * 1000.0 * speed).toLong())
    if (win <= 0L) return null
    if (heard != null && heard > durationMs * VERA_CREDITS_FROM && heard <= durationMs - 5000) return inCredits(heard)
    return durationMs - win
}

/**
 * Vera (REV 131): continuous fallback Up Next card window (ms before end) when credit times aren't known.
 * The countdown's length on short clips (30 s–2 min), a second more for each minute after that (19 s at 11 min), and quickly up to
 * [cardMs] from 15 to 20 min: a cartoon's credits are shorter than the setting (`veraNextCardWindowSec`, PlayerControlsSpec.lean section 5).
 */
internal fun veraUpNextCardWindowMs(durationMs: Long, cardMs: Long, countdownMs: Long): Long {
    if (durationMs < 30_000L || cardMs <= 0L) return 0L
    val durSec = durationMs / 1000.0
    val cardSec = cardMs / 1000.0
    val cdSec = (countdownMs / 1000.0).coerceAtLeast(0.0)
    val winSec = minOf(cardSec, durSec / 3.0, cdSec + maxOf(0.0, (durSec - 120.0) / 60.0) + maxOf(0.0, (durSec - 900.0) / 7.0))
    return (winSec * 1000.0).toLong()
}

/**
 * Vera: the [stream] the page handed over, as its player has it by now, so that another player can go on with it: with the
 * subtitles that addons brought meanwhile, the next episode (null: none) and the times to skip.
 */
internal fun veraStreamNow(stream: JSONObject, subtitles: List<LateSubtitle>, next: JSONObject?, skips: List<Segment>): JSONObject {
    val now = JSONObject(stream.toString())
    val all = now.optJSONArray("subtitles") ?: JSONArray().also { now.put("subtitles", it) }
    val have = (0 until all.length()).mapNotNullTo(HashSet()) { all.optJSONObject(it)?.optString("url") }
    for (s in subtitles) if (have.add(s.url) && !s.url.startsWith("borrow-sub://")) all.put(JSONObject().put("url", s.url).put("lang", s.lang).put("label", s.label).put("source", s.source))
    if (next == null) now.remove("next") else now.put("next", next)
    return now.put("skips", JSONArray().apply {
        for (s in skips) put(JSONObject().put("type", s.type).put("start", s.start).put("end", if (s.end < 0) JSONObject.NULL else s.end))
    })
}

data class LateSubtitle(
    val url: String,
    val lang: String,
    val label: String,
    val source: String = "addon",
    val start: Boolean = false,
    val mimeType: String? = null,
    val sameLength: Boolean = false,
)

data class SelectedSubtitle(
    val url: String,
    val lang: String?,
    val label: String?,
)

/** Vera: a subtitle file the player can show. [id]: the player's name for it */
data class SubtitleFile(val id: String, val url: String, val lang: String?, val label: String?)

@UnstableApi
interface PlayerHost {
    val activity: PlayerActivity
    val playerView: PlayerView
    val seekFlash: TextView
    fun seek(direction: Int)
    fun shiftSubtitles(byMs: Long): Long
    /** Thread-safe raw subtitle delay in microseconds (safe to read from ExoPlayer's playback thread). */
    val subtitleDelayUs: Long get() = 0L
    /** The dialogue's size, as a part of the picture's height (signs keep their file's) */
    fun subtitleTextSize(fraction: Float) {}
    fun flash(text: String, forMs: Long)
    fun leaveParty()
    /** Closes the player ([positionMs]/[durationMs]: where another app left it, instead of this one) */
    fun finishWith(ended: Boolean = false, next: Boolean = false, positionMs: Long? = null, durationMs: Long? = null)
    fun activeResolvedHint(uri: String): String? = null
    /** Vera: where the credits start by what was looked up (ms), null when that's unknown */
    val creditsOnlineMs: Long? get() = null
    fun consumeResolvedHint(uri: String): String? = null
    fun activeExternalSubtitle(): SelectedSubtitle? = null
    /** Vera: every subtitle file, those the video has and those that came later */
    fun subtitleFiles(): List<SubtitleFile> = emptyList()
    /** The one turned on, with its track's id (its own, when it's in a slot); null for the video's own or none. A [lead] doesn't change it. */
    fun subtitleFileOn(): Pair<String, SubtitleFile>? = null
    /** The same for one that shows only for a moment after a jump back, which [subtitleFileOn] leaves out */
    fun subtitleFileReplayed(): Pair<String, SubtitleFile>? = null
    /** [file] as the player shows it; null when it can't be had. Blocks. [toShow]: else only its words matter. */
    fun readSubtitles(file: SubtitleFile, toShow: Boolean): VeraSubtitleFile? = null
    /** Shows this instead of the track it's for (VeraSubtitleLead.kt) */
    fun lead(lead: VeraSubtitleLead?) {}
    /** How much later the viewer wants subtitles, on top of a [lead]'s timing */
    fun delaySubtitles(toMs: Long) {}
    /** [stream] with all that came after the player opened: the TV goes on with that (Cast.takeOver) */
    fun streamNow(stream: JSONObject): JSONObject = stream
    fun attachLateSubtitlesAndSelect(lang: String?, label: String?, url: String?, all: List<LateSubtitle> = emptyList()) {}
    /** The same video at the same place, made anew by the player's sources; [choose] picks its tracks */
    fun reload(choose: (ExoPlayer) -> Unit) {}
    /** Real format for an active reload-free standby slot (late subtitle or borrowed audio); null hides inactive slots. */
    fun standbyFormat(id: String): androidx.media3.common.Format? = null
    /** Vera: subtitles found while the video plays, in another copy of it: they join those to choose from */
    fun addLateSubtitles(more: List<LateSubtitle>) {}
    /** Vera: none of another copy may be shown any more; one that is on goes off */
    fun dropBorrowedSubtitles() {}
    /** The viewer picked a subtitle or turned them off: one still on its way isn't wanted any more */
    fun userSubtitleAction() {}
    /** Sign-line collector for ASS signs rendered by libass when active; null when libass isn't running. */
    fun borrowSignLines(): com.notdxbi.dxbi.tv.playback.VeraSignLines? = null
    /** Keeps subtitles on in [language] when leaving a borrowed dub whose paired borrowed subtitle was active. */
    fun fallbackBorrowedSubtitle(language: String?): Boolean = false
}

/** The flavor's part of the player: controls, gestures, small window, lock screen, downloads and playback hooks */
@UnstableApi
interface PlayerHooks {
    /** True when playback reads from local phone storage rather than an online HTTP stream. */
    val isLocal: Boolean get() = false
    /** Where the video comes from (a download plays from the phone) */
    fun dataSource(online: DataSource.Factory): DataSource.Factory = online
    fun controls(exo: ExoPlayer, sound: SoundMode, zoom: PictureZoom, accent: Int, hasNext: Boolean, showClock: Boolean): Controls? = null
    fun started(exo: ExoPlayer, controls: Controls) {}
    /** Vera: the video loads now: what it needn't wait for can start */
    fun prepared() {}
    /** Vera: where the credits start by their music (ms), only for the Up Next card: a guess never marks anything watched, nor skips. Null: unknown. */
    val creditsHeardMs: Long? get() = null
    /** Vera: who listens to the video's sound as it loads */
    val listener: VeraSoundListener? get() = null
    /** Vera (TV): who wants to know how long an MKV's pictures last (ns), as its tracks are read */
    val frameTime: ((track: Int, ns: Long) -> Unit)? get() = null
    /** Vera (TV): a picture or sound renderer that waits for the TV to change its mode; elsewhere the same one */
    fun held(renderer: androidx.media3.exoplayer.Renderer): androidx.media3.exoplayer.Renderer = renderer
    /** A subtitle's id: where it came from, for the subtitle menu */
    fun subtitleId(source: String, index: Int): String? = null
    /** The video's shape, or playing or not, changed */
    fun changed() {}
    /** Leaving the app (Home) */
    fun leaving() {}
    /** PlayerActivity moved to STARTED with an active ExoPlayer. */
    fun onActivityStart(exo: ExoPlayer) {}
    /** PlayerActivity moved to STOPPED (Home / screensaver). */
    fun onActivityStop() {}
    /** Where the video got to; true when it keeps that itself (a download), rather than the page. [creditsAt]: where
     *  the credits start (seconds, 0 unknown): closed past them is finished */
    fun keep(positionMs: Long, durationMs: Long, ended: Boolean, creditsAt: Double = 0.0, closing: Boolean = false, atZero: Boolean = false): Boolean = false
    fun release() {}

    // Vera (REV 88, VeraPlayback.kt): the stream's client, the player's buffers and retries,
    // a lost connection waited for, and how the playback went
    fun http(builder: okhttp3.OkHttpClient.Builder): okhttp3.OkHttpClient = builder.build()
    fun player(builder: ExoPlayer.Builder, sources: androidx.media3.exoplayer.source.DefaultMediaSourceFactory) {}
    /** Vera: the player's videos, with a sound track that isn't in the file (BorrowSource) */
    fun sources(own: androidx.media3.exoplayer.source.MediaSource.Factory): androidx.media3.exoplayer.source.MediaSource.Factory = own
    /** Vera: sound from another copy, for the TV's [PlayerControls]; null in the web TV app */
    val borrowed: com.notdxbi.dxbi.tv.playback.BorrowedAudio? get() = null
    /** Real display format for an active borrowed-audio standby slot; null for inactive slots. */
    fun standbyFormat(id: String): androidx.media3.common.Format? = null
    /** Vera: [url] is one of another copy's subtitles, which only [readBorrowedSubtitle] can read */
    fun isBorrowedSubtitle(url: String): Boolean = false
    /** It's here already, so reading it asks nothing of anyone */
    fun isBorrowedSubtitleLoaded(url: String): Boolean = false
    /** Off the main thread. [signStage] gets its fonts before this answers. Null for one that can't be had, or wasn't [borrowedSubtitlePicked]. */
    fun readBorrowedSubtitle(url: String, signStage: com.notdxbi.dxbi.tv.playback.VeraSignStage?, signLines: com.notdxbi.dxbi.tv.playback.VeraSignLines): com.notdxbi.dxbi.tv.playback.VeraSubtitleFile? = null
    /** The viewer picked [url]; null: another subtitle, or none */
    fun borrowedSubtitlePicked(url: String?) {}
    /** One that was picked couldn't be had */
    fun borrowedSubtitleFailed(url: String): Boolean = false
    /** Vera: what the sound goes through first (BorrowShift). Asked once, after [sources]. */
    val soundShift: androidx.media3.common.audio.AudioProcessor? get() = null
    /** Vera: the player's sound output, with another copy's sound mixed in before it (BorrowMix) */
    fun soundOutput(own: androidx.media3.exoplayer.audio.AudioSink): androidx.media3.exoplayer.audio.AudioSink = own
    /** Vera: the language of the sound that plays, when it isn't the video's own; else null */
    val heard: String? get() = null
    /** True when the hook deals with [error] itself; [close] closes as the player would have */
    fun failed(error: androidx.media3.common.PlaybackException, close: (androidx.media3.common.PlaybackException) -> Unit): Boolean = false
    fun failureStats(): Map<String, Any>? = null
    fun bandwidthFailed(): Boolean = false
    /** Vera: the video that came is a small clip that says why there's none, by its length (VeraStandIn) */
    fun standIn(durationMs: Long): Throwable? = null
    /** Vera: where the film itself last was, null before it played: what such a clip closes at */
    val filmPlaceMs: Long? get() = null
    fun closing(positionMs: Long, durationMs: Long) {}
    /** Vera: the player rebuilds its video at the same place (a subtitle that came later): not a stall */
    fun reloading() {}
    /** Waiting for the network: a watch party hears it as buffering */
    val waiting: Boolean get() = false
    /** Its video plays on in another app right now (Play in another app), which says where it got to when it closes */
    val elsewhere: Boolean get() = false
}
