package com.notdxbi.dxbi.tv.playback

/**
 * The connected TV as a cast talks to it: the Cast SDK's client (CastSdkTv.kt), or a pretend one in the tests. Main thread
 * only, and an answer never comes before the call that asked for it is over.
 */
interface CastTv {
    enum class Says { IDLE, LOADING, BUFFERING, PLAYING, PAUSED }

    /** The TV's last status, in its own words. [tag] and [url]: the video it names. [why]: the reason it's idle, if it gives one. */
    data class Told(
        val tag: CastLoad.Tag?,
        val url: String?,
        val says: Says,
        val why: CastLoad.Event?,
        val placeMs: Long,
        val speed: Double,
        val speedSupported: Boolean,
        /** What whoever sent the video called it; null: nothing */
        val title: CastTitle? = null,
    )

    /** A video as it's sent, and how it's to play */
    data class Load(
        val tag: CastLoad.Tag,
        val url: String,
        val contentType: String?,
        /** It comes from this phone, in parts */
        val throughPhone: Boolean,
        val title: CastTitle,
        val tracks: List<CastTrack>,
        val placeMs: Long,
        val playing: Boolean,
        val speed: Double,
        val style: CastSubtitleStyle,
    )

    /** [CALLED_OFF]: stopped before it started, which the SDK also says when the connection dropped */
    enum class Answer { YES, NO, CALLED_OFF }

    interface Ear {
        /** There is a new [told] */
        fun status()
        /** Every five seconds while it plays */
        fun tick()
    }

    val connected: Boolean
    /** Null: the TV has no video at all */
    val told: Told?
    /** About where the video is by now, worked out from what the TV said last */
    val placeMs: Long
    /** 0: not known yet */
    val durationMs: Long

    /** Hears the TV from now on, in place of whoever did before; null: nobody */
    fun listen(ear: Ear?)

    fun load(load: Load, answer: (Answer) -> Unit)
    fun setPlaying(on: Boolean, done: (Boolean) -> Unit)
    fun seek(placeMs: Long, done: (Boolean) -> Unit)
    fun setSpeed(speed: Double, done: (Boolean) -> Unit)
    /** Shows these of the tracks the TV has, and no others */
    fun show(tracks: List<CastTrack>, done: (Boolean) -> Unit)
    fun setStyle(style: CastSubtitleStyle, done: (Boolean) -> Unit)
    /** Asks for a status: [told] is new once it's [done] */
    fun ask(done: (Boolean) -> Unit)
    /** Ends the video. The connection stays. */
    fun stop()
}
