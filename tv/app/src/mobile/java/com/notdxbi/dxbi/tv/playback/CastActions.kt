package com.notdxbi.dxbi.tv.playback

import androidx.compose.runtime.Immutable

/** A part of the video the screen offers to skip. [type]: as in `Segment` ("intro", "recap", "credits"…) */
@Immutable
data class CastSkip(val type: String, val startMs: Long, val endMs: Long)

/** The episode after this one, as far as it's known before it's looked for. [facts]: "46 min"; [about]: what happens in it. */
@Immutable
data class CastNext(val title: String, val episode: String, val art: String? = null, val facts: String = "", val about: String = "")

/** A sound track of the file. [id]: its name to `CastActions.chooseAudio`. */
@Immutable
data class CastAudio(val id: String, val name: String, val detail: String, val language: String?, val chosen: Boolean)

/** On the way from one video to another: Next, another stream, or a spare for one that failed */
@Immutable
data class CastTransition(val kind: Kind, val step: Step, val error: String? = null) {
    enum class Kind { NEXT, STREAM, SPARE }

    /** [STILL_LOOKING]: after 10 s. [FAILED]: over, with [error]; `CastActions.retry` asks again. */
    enum class Step { LOOKING, STILL_LOOKING, FAILED }
}

/** A cast that waits for the viewer's choice of subtitles before it's sent. More of [subtitles] can still come in. */
@Immutable
data class CastPending(
    val title: CastTitle,
    val deviceName: String?,
    val subtitles: List<CastSubtitle>,
    /** The address of the one that fits best; null: none does, or the viewer watches without */
    val best: String?,
    /** What the stream is, under its title: "1080p · 4.2 GB · Torrentio" */
    val stream: String = "",
    /** Which cast asks: what was picked for one before isn't picked for this one */
    val ask: Int = 0,
    val languages: CastLanguages = CastLanguages(),
)

/** Everything the cast screen, its sheets and the bar over the tabs can ask for. Main thread only. */
interface CastActions {
    fun setPlaying(on: Boolean)
    fun seek(positionMs: Long)
    fun setSpeed(speed: Double)
    /** 0 to 1, the TV's own volume */
    fun setVolume(volume: Double)
    fun setMuted(on: Boolean)

    /** Null: off */
    fun chooseSubtitle(url: String?)
    fun shiftSubtitles(byMs: Long)
    /** Subtitles where they belong again: as the file has them, or as Vera found */
    fun resetTiming()
    fun setAutoSync(on: Boolean)
    fun setSubtitleStyle(look: CastSubtitleLook, linePercent: Int?)
    fun retrySubtitles()

    /** A [CastAudio.id]: the video goes on at the same place with that sound */
    fun chooseAudio(id: String)
    /** A [VeraQuality.link]: the video goes on at the same place from that stream. After a failure it can be the one that failed. */
    fun chooseStream(link: String)
    fun next()
    /** Stops looking for the next video */
    fun cancelTransition()
    fun retry()

    /** The video goes on in the phone's player */
    fun watchOnPhone()
    /** The video on the TV ends; the TV stays connected */
    fun stop()
    fun disconnect()

    /** The answer to a [CastPending]: null is off */
    /** [picked]: the viewer tapped it, rather than leaving the one that was marked */
    fun startPending(subtitle: String?, picked: Boolean)
    fun cancelPending()
}
