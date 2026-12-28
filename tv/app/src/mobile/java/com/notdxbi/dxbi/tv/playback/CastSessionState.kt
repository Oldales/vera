package com.notdxbi.dxbi.tv.playback

import androidx.compose.runtime.Immutable
import java.util.Locale
import org.json.JSONObject

/** What the TV plays, as it's shown */
@Immutable
data class CastTitle(
    val title: String,
    val episode: String,
    val art: String?,
    /** Under the title of a film: "2014 · 2h 49m · Sci-Fi" */
    val facts: String = "",
)

/**
 * A subtitle there is to choose. [url]: its address as the addon gave it, which is also its name to `Cast.chooseSubtitle`.
 * [source]: where it's from, as [VeraSubtitles.detail] takes it. [detail]: what is known about it, to show under its name
 * ("OpenSubtitles · SRT"); when it's empty the screen says where it's from.
 */
@Immutable
data class CastSubtitle(
    val url: String,
    val name: String,
    val language: String?,
    val source: Int = VeraSubtitles.FROM_ADDON,
    val detail: String = "",
)

/**
 * The subtitle chosen (null: off), how much later the viewer wants it, and how far down the picture (null: where the file says).
 * [fit]: what Vera shows for it, once it found that; [offsetMs] comes on top.
 */
@Immutable
data class CastChoice(val subtitle: String? = null, val offsetMs: Long = 0L, val linePercent: Int? = null, val fit: CastFit? = null) {
    /** The file that shows */
    val file get() = subtitle?.let { fit?.file ?: it }
    val timing get() = CastTiming.of(fit?.timing ?: SyncTiming.OWN).later(offsetMs)

    companion object {
        /**
         * What the phone's player showed while its subtitles synced themselves: [file] at Vera's [timing], and [lateMs] later at
         * [placeMs] of the video in all. [held]: what's between those two is the viewer's own. Else all of it is Vera's to go on from.
         */
        fun fromPhone(file: String, timing: SyncTiming, lateMs: Long, placeMs: Long, held: Boolean): CastChoice =
            if (held) CastChoice(file, lateMs - CastTiming.of(timing).lateAt(placeMs), fit = CastFit(file, timing).takeIf { timing != SyncTiming.OWN })
            else CastChoice(file, fit = CastFit(file, SyncTiming(timing.speed, ((placeMs - lateMs) / timing.speed - placeMs) / 1000)))
    }
}

/** How subtitles look: [size] times the one in the viewer's settings, and a colour (ARGB) that is null is the settings' too */
@Immutable
data class CastSubtitleLook(val size: Float = 1f, val color: Int? = null, val background: Int? = null)

/** The viewer's languages by their settings, most wanted first: what the menus begin with, as in the phone's player
 *  (`PlayerTrackController.subtitleMenuLanguages`, `audioMenuLanguages`), never what was picked last */
@Immutable
data class CastLanguages(val subtitles: List<String> = emptyList(), val audio: List<String> = emptyList()) {
    companion object {
        fun of(stream: JSONObject, device: String = Locale.getDefault().language): CastLanguages {
            fun said(name: String) = stream.optString(name)
            return CastLanguages(
                VeraSubtitles.preferredLanguages(said("subtitleLanguage"), said("subtitleMenuLanguage"), said("subtitleLanguage2"), said("audioLanguage"), device),
                VeraSubtitles.preferredLanguages(said("audioLanguage"), said("originalLanguage"), device),
            )
        }
    }
}

/** What the cast screen and the bar over the tabs draw */
@Immutable
data class CastUiState(
    val connection: Connection = Connection.OFF,
    val deviceName: String? = null,
    val playback: Playback = Playback.NOTHING,
    val title: CastTitle? = null,
    /** The video goes through this phone: it takes longer to start, and the phone has to stay on the Wi-Fi */
    val throughPhone: Boolean = false,
    /** Vera was away and asks the TV what it does now: until it answers, the place and playing or paused can be old */
    val checking: Boolean = false,
    /** Other subtitles are on their way to the TV; what plays plays on */
    val changingSubtitles: Boolean = false,
    /** The chosen sound ([CastAudio.chosen]) is on its way to the TV; what plays plays on, but for the moment it's exchanged */
    val changingAudio: Boolean = false,
    /** The TV loads the video once more, so it stands still meanwhile */
    val standsStill: Boolean = false,
    /** The chosen subtitle never got to the TV. `Cast.retrySubtitles` sends it again. */
    val subtitlesFailed: Boolean = false,
    /** Where the video was at [positionAtMs] (the phone's clock since it started): [positionAt] says where it is now */
    val positionMs: Long = 0L,
    val positionAtMs: Long = 0L,
    /** 0 until the TV says it */
    val durationMs: Long = 0L,
    val subtitles: List<CastSubtitle> = emptyList(),
    /** The address of the one that fits this video best, marked in the list; null: none is known to */
    val bestSubtitle: String? = null,
    val languages: CastLanguages = CastLanguages(),
    val choice: CastChoice = CastChoice(),
    val sync: CastAutoSync? = null,
    val subtitleLook: CastSubtitleLook = CastSubtitleLook(),
    val speed: Double = 1.0,
    val speedSupported: Boolean = false,
    /** 0 to 1; null while the TV doesn't say */
    val volume: Double? = null,
    val muted: Boolean = false,
    val skips: List<CastSkip> = emptyList(),
    /** Where the credits begin, for the seek bar; null when it isn't known */
    val creditsAtMs: Long? = null,
    /** Null: there is no next episode */
    val next: CastNext? = null,
    /** Only streams a TV can play, the one that plays included */
    val streams: List<VeraQuality> = emptyList(),
    /** Empty until the file was looked into, or when it can't be */
    val audio: List<CastAudio> = emptyList(),
    val transition: CastTransition? = null,
    /** The TV plays something Vera has no record of: it can be steered, and nothing is saved */
    val controlsOnly: Boolean = false,
    /** Why the last cast ended, when it went wrong; gone with the next one */
    val error: String? = null,
) {
    enum class Connection { OFF, CONNECTED, RECONNECTING }

    /** [STARTING]: until the first picture. [BUFFERING]: only in the middle of a video that was playing. */
    enum class Playback { NOTHING, STARTING, PLAYING, PAUSED, BUFFERING }

    /** Where the video is at [nowMs] (the same clock), without asking the TV */
    fun positionAt(nowMs: Long): Long {
        if (playback != Playback.PLAYING || standsStill || connection != Connection.CONNECTED) return positionMs
        val now = positionMs + ((nowMs - positionAtMs).coerceAtLeast(0) * speed).toLong()
        return if (durationMs > 0) now.coerceAtMost(maxOf(durationMs, positionMs)) else now
    }
}

/**
 * One playback on the TV: what goes along with every load of it (its place, playing or paused, the speed, the subtitles),
 * and what the TV says about the newest one. Each function gives the state after something happened; CastRun.kt does the rest.
 */
data class CastSessionState(
    val title: CastTitle,
    val placeMs: Long,
    val placeAtMs: Long = 0L,
    val durationMs: Long = 0L,
    /** What the viewer wants, not what a device that is still loading says */
    val playing: Boolean = true,
    val speed: Double = 1.0,
    val speedSupported: Boolean = false,
    /** Everyone in a watch party watches at normal speed */
    val party: Boolean = false,
    /** And its host says what comes next. (Another host can be chosen meanwhile, so [extras] keeps it.) */
    val guest: Boolean = false,
    val subtitles: List<CastSubtitle> = emptyList(),
    /** The address of the one that fits best ([CastUiState.bestSubtitle]) */
    val best: String? = null,
    val languages: CastLanguages = CastLanguages(),
    /** What the viewer chose last, which the newest load can still be without */
    val choice: CastChoice = CastChoice(),
    /** The viewer picked that very subtitle, or had it on the phone: it's never swapped for another */
    val picked: Boolean = false,
    val sync: CastAutoSync? = null,
    val look: CastSubtitleLook = CastSubtitleLook(),
    val extras: CastExtras = CastExtras(),
    val subtitlesFailed: Boolean = false,
    val reconnecting: Boolean = false,
    /** Vera was away, and the TV hasn't answered yet what it does now (`theTvsWordComesFirst`) */
    val checking: Boolean = false,
    val throughPhone: Boolean = false,
    /** The newest load changes a video that played, rather than starting one */
    private val change: Boolean = false,
    /** What it changes is the sound */
    private val sound: Boolean = false,
    /** The phone looks into the file for another sound, and what plays plays on */
    val soundAsked: Boolean = false,
    /** The TV answered it: until then what the TV says can still be about the one before */
    val answered: Boolean = false,
    /** It was seen playing ([CastMoving]) */
    val seen: Boolean = false,
    val says: CastTv.Says? = null,
    /** The TV said PLAYING about this load, so when it says PAUSED somebody paused it */
    private val saidPlaying: Boolean = false,
    /** Play or pause was asked on the phone, or a seek, and the TV didn't do it yet: what it says meanwhile is from before */
    val playAsked: Boolean = false,
    val seekAsked: Boolean = false,
) {
    /** A load is sent: it carries everything there is to carry, so nothing is left to ask */
    fun sent(change: Boolean, throughPhone: Boolean, sound: Boolean = false) = copy(
        change = change, sound = sound, throughPhone = throughPhone, answered = false, seen = false, says = null, saidPlaying = false,
        playAsked = false, seekAsked = false, subtitlesFailed = false, checking = false,
    )

    fun answered() = copy(answered = true)

    /** What the TV says about the newest load. [placeMs]: 0 when it doesn't know. */
    fun told(says: CastTv.Says, placeMs: Long, durationMs: Long, speedSupported: Boolean, seen: Boolean, nowMs: Long): CastSessionState {
        if (reconnecting || !answered) return this
        val place = placeMs.takeIf { it > 0 && !seekAsked }
        val saidPlaying = saidPlaying || says == CastTv.Says.PLAYING
        return copy(
            says = says, saidPlaying = saidPlaying, seen = seen, speedSupported = speedSupported,
            playing = when {
                playAsked -> playing
                says == CastTv.Says.PLAYING -> true
                // (some devices say PAUSED before they begin)
                says == CastTv.Says.PAUSED && saidPlaying -> false
                else -> playing
            },
            placeMs = place ?: this.placeMs,
            placeAtMs = if (place != null) nowMs else placeAtMs,
            durationMs = if (durationMs > 0) durationMs else this.durationMs,
        )
    }

    fun playAsked(on: Boolean) = copy(playing = on, playAsked = true)
    fun seekAsked(placeMs: Long, nowMs: Long) = copy(placeMs = placeMs, placeAtMs = nowMs, seekAsked = true)

    /** The connection dropped: the cast stays, at the place it had */
    fun suspended() = copy(reconnecting = true, checking = false)
    fun resumed() = copy(reconnecting = false)

    /** A TV says PLAYING, BUFFERING and PLAYING again after every load. None of it shows before the video really plays. */
    private val playback: CastUiState.Playback get() = when {
        !playing && (seen || change || says == CastTv.Says.PAUSED) -> CastUiState.Playback.PAUSED
        !seen && !change -> CastUiState.Playback.STARTING
        seen && (says == CastTv.Says.BUFFERING || says == CastTv.Says.LOADING) -> CastUiState.Playback.BUFFERING
        else -> CastUiState.Playback.PLAYING
    }

    // (paused, no picture will move: the TV's answer is all there is)
    private val changing get() = change && !seen && !(answered && !playing)

    fun ui(deviceName: String?) = CastUiState(
        connection = if (reconnecting) CastUiState.Connection.RECONNECTING else CastUiState.Connection.CONNECTED,
        deviceName = deviceName, playback = playback, title = title, throughPhone = throughPhone, checking = checking,
        changingSubtitles = changing && !sound, changingAudio = soundAsked || changing && sound, standsStill = changing,
        positionMs = placeMs, positionAtMs = placeAtMs, durationMs = durationMs,
        subtitles = subtitles, bestSubtitle = best, languages = languages, choice = choice, sync = sync, subtitlesFailed = subtitlesFailed, subtitleLook = look,
        speed = speed, speedSupported = speedSupported && !party,
        skips = extras.skips(durationMs), creditsAtMs = creditsAtSec.takeIf { it > 0 }?.let { (it * 1000).toLong() },
        next = extras.next.takeIf { !guest }, streams = extras.streams.map { if (it.current) it.copy(note = howItPlays) else it }, audio = extras.audio,
    )

    /** Known of the stream that plays only: nothing tells the sound of the others */
    private val howItPlays get() = when {
        throughPhone -> CastSound.THROUGH_PHONE
        seen -> CastSound.DIRECT
        else -> ""
    }

    /** For the page, which counts a video closed in its credits as watched */
    val creditsAtSec: Double get() = extras.creditsAtSec(durationMs)
}
