package com.notdxbi.dxbi.tv.playback

import org.json.JSONObject

/**
 * One load sent to a Cast device: what its answers and statuses mean for the cast (`CastLoadSpec.lean`).
 * With a subtitle attached, a Cast device refuses a video whose host sends no CORS headers, so a load that never
 * played is sent once more without subtitles. One the phone converts (CastRelay.kt) is sent once more from its own link
 * first, also when it fails half-way: the phone can lose the Wi-Fi. The other way round, one sent from its [own] link
 * that dies before its first picture goes through the phone once, if the phone can. A [reload] sends the video that plays
 * once more, with other subtitles, and when that fails the cast goes [back] to the last load that worked, once. One that got
 * [lost] with the connection is sent again as it was, once. A status about another load says nothing about this one ([hear]).
 */
class CastLoad(
    subtitles: Boolean,
    val converted: Boolean = false,
    own: Own = Own.KNOWN,
    played: Boolean = false,
    back: Working? = null,
    /** One was lost with the connection already since the viewer last asked for something */
    private val lost: Boolean = false,
) {
    /** What is known of the video's own link */
    enum class Own {
        /** It was sent without looking into the file, or the file looked plain: the phone can still try it */
        UNTRIED,
        /** The phone looked: it converts it already, or can't, or it's nothing it could look into */
        KNOWN,
        /** It died before its first picture, which is why the phone converts it now */
        FAILED,
    }

    /** How a load that worked was sent: what a failed reload goes back to */
    data class Working(val subtitles: Boolean, val converted: Boolean, val own: Own = Own.KNOWN)

    enum class Event {
        ACCEPTED, REFUSED,
        /** Stopped before it started */
        CALLED_OFF,
        /** A status naming this load's video */
        ACTIVE,
        /** The same, and it was seen playing: [CastMoving], never the device's word for it alone */
        PLAYING,
        ERROR, FINISHED, CANCELED, INTERRUPTED,
        /** The device had time to ask the phone for the converted video, and didn't */
        UNASKED,
        /** The device plays another app's video */
        TAKEN_OVER,
        /** 25 s without the device's answer */
        UNANSWERED,
        /** The connection was gone, and the device is back without this load, which it hadn't answered */
        LOST,
    }
    enum class Step { NONE, DIRECT, THROUGH_PHONE, WITHOUT_SUBTITLES, GO_BACK, SAME_AGAIN, ENDED, STOPPED, FAILED }

    /** One is on: those the phone serves along with its own video can be listed while they're off */
    var subtitles = subtitles
        private set
    var own = own
        private set
    /** The device was seen playing this video, in this load or in one before it */
    var played = played
        private set
    /** The device answered this load: until then its progress can be the video before's */
    var answered = false
        private set
    /** This load reached the device. Until then it's pending. */
    var begun = false
        private set
    /** Only a reload not yet seen playing has one: the last load that worked */
    var back = back
        private set
    /** It ended or failed: what comes next is another load, if any */
    var over = false
        private set

    fun on(event: Event): Step {
        if (over) return Step.NONE
        when (event) {
            Event.ACCEPTED -> { answered = true; begun = true }
            Event.ACTIVE -> begun = true
            Event.PLAYING -> { begun = true; if (answered) { played = true; back = null } }
            Event.REFUSED -> return end(failure())
            Event.CALLED_OFF -> return end(Step.STOPPED)
            Event.ERROR -> if (begun) return end(failure())
            Event.FINISHED -> if (begun) return end(Step.ENDED)
            Event.CANCELED -> if (begun) return end(Step.STOPPED)
            Event.INTERRUPTED -> if (answered) return end(Step.STOPPED)
            Event.UNASKED -> if (converted && (back != null || !played)) return end(failure())
            // (what another app played before Vera's first load is answered isn't a takeover)
            Event.TAKEN_OVER -> if (answered || back != null) return end(Step.STOPPED)
            Event.UNANSWERED -> if (!begun) return end(failure(heard = false))
            Event.LOST -> if (!answered) return end(if (lost) failure(heard = false) else Step.SAME_AGAIN)
        }
        return Step.NONE
    }

    /** [heard]: the device said so, rather than nothing at all */
    private fun failure(heard: Boolean = true) = when {
        back != null -> Step.GO_BACK
        converted && own != Own.FAILED -> Step.DIRECT
        played -> Step.FAILED
        !converted && own == Own.UNTRIED && heard -> Step.THROUGH_PHONE
        subtitles -> Step.WITHOUT_SUBTITLES
        else -> Step.FAILED
    }
    private fun end(step: Step): Step { over = true; return step }

    /** The phone looked into the file and can't serve it: what is done instead of [Step.THROUGH_PHONE] */
    fun otherwise(): Step {
        own = Own.KNOWN
        return failure()
    }

    /**
     * What is done instead of [step] when the device may not get the video's own link (`barredLinkIsNeverSent`). [relay]: the one
     * a load to go back to went through still runs.
     */
    fun withoutLink(step: Step, relay: Boolean): Step = when (step) {
        Step.DIRECT, Step.WITHOUT_SUBTITLES -> Step.FAILED
        Step.GO_BACK -> if (relay && back?.converted == true) step else Step.FAILED
        else -> step
    }

    /** A subtitle the device has was switched on or off: what is sent after this goes by that */
    fun switched(on: Boolean) { subtitles = on }

    /** The load sent after this one, if any. [relay]: the one a load to go back to went through still runs (`relayGoneMeansTheLink`). */
    fun again(after: Step, relay: Boolean = true): CastLoad? = when (after) {
        Step.DIRECT -> CastLoad(subtitles, lost = lost)
        Step.THROUGH_PHONE -> CastLoad(subtitles, converted = true, own = Own.FAILED, lost = lost)
        // (a link that died with a subtitle can have died of it)
        Step.WITHOUT_SUBTITLES -> CastLoad(subtitles = false, own = if (own == Own.FAILED) Own.KNOWN else own, lost = lost)
        Step.GO_BACK -> back?.let { CastLoad(it.subtitles, it.converted && relay, it.own, played = true, lost = lost) }
        Step.SAME_AGAIN -> CastLoad(subtitles, converted, own, played, back, lost = true)
        else -> null
    }

    /**
     * The load that sends the video as [next] says, in place of this one. Null before the first picture: there is nothing
     * to go back to yet, so a change of subtitles waits for it. While this is itself a reload that wasn't seen playing, the
     * next one goes back to what this one would have.
     */
    fun reload(next: Working): CastLoad? {
        if (over) return null
        val worked = back ?: if (played) Working(subtitles, converted, own) else return null
        return CastLoad(next.subtitles, next.converted, next.own, played = true, back = worked)
    }

    /**
     * The connection was gone and is back. An answer that was on its way got lost with it, which isn't a refusal: the
     * device either names this load now ([named]) or never got it.
     */
    fun afterReconnect(named: Boolean): Event? = if (answered) null else if (named) Event.ACCEPTED else Event.LOST

    companion object {
        /** A load from before Vera was closed. The TV names it, so it's answered (`pickedUp`). */
        fun pickedUp(how: Working, played: Boolean, back: Working?) =
            CastLoad(how.subtitles, how.converted, how.own, played, back).apply { answered = true; begun = true }
    }

    /** A playback and the load of it: what every load carries, and the device hands back in its statuses */
    data class Tag(val playback: String, val load: Int) {
        fun json(): JSONObject = JSONObject().put(VERA, true).put(PLAYBACK, playback).put(LOAD, load)

        companion object {
            private const val VERA = "vera"
            private const val PLAYBACK = "playbackId"
            private const val LOAD = "loadNo"

            /** Null when it isn't Vera's */
            fun of(json: JSONObject?): Tag? =
                if (json?.optBoolean(VERA) != true || !json.has(LOAD)) null else Tag(json.optString(PLAYBACK), json.optInt(LOAD))
        }
    }

    /** What a status is about */
    sealed interface About {
        data class Vera(val tag: Tag) : About
        /** No video named, or one that can't be told */
        data object Nothing : About
        data object OtherApp : About
    }

    sealed interface Status {
        /** Loading, paused or playing. [playing]: seen playing, as in [Event.PLAYING] */
        data class Active(val playing: Boolean) : Status
        /** [why]: [Event.ERROR], [Event.FINISHED], [Event.CANCELED] or [Event.INTERRUPTED]; null when the device gives no reason */
        data class Idle(val why: Event?) : Status
    }

    /** What a status means for this load, which is [now]; null: nothing */
    private fun meaning(now: Tag, about: About, status: Status): Event? = when (about) {
        is About.Vera -> if (about.tag != now) null else when (status) {
            is Status.Active -> if (status.playing) Event.PLAYING else Event.ACTIVE
            is Status.Idle -> status.why
        }
        // (an empty device without a reason: over, but not the video's end, which would mark it as watched)
        About.Nothing -> if (status is Status.Idle && begun) status.why ?: Event.CANCELED else null
        About.OtherApp -> if (status is Status.Active) Event.TAKEN_OVER else null
    }

    fun hear(now: Tag, about: About, status: Status): Step = meaning(now, about, status)?.let(::on) ?: Step.NONE
}

/**
 * The numbers of a playback's loads: each above every one before it, also after the app was closed or the video went to
 * the phone and back, so nothing the device still says about an older load can be taken for a newer one's
 * (`CastLoadSpec.lean`, `numbersOnlyGoUp`). [kept] reads the last one kept on the phone, [keep] writes it.
 */
class CastLoadNumbers(private val kept: () -> CastLoad.Tag?, private val keep: (CastLoad.Tag) -> Unit) {
    private var last: CastLoad.Tag? = null

    /**
     * [player]: the number the phone's player was opened with, when the video comes from there; [tv]: the one the device
     * names for this playback; 0 when there is none. It's kept before the load is sent: the app can close in between, and
     * then a number is only skipped.
     */
    fun next(playback: String, player: Int, tv: Int): CastLoad.Tag {
        fun CastLoad.Tag?.number() = this?.takeIf { it.playback == playback }?.load ?: 0
        val tag = CastLoad.Tag(playback, maxOf(last.number(), kept().number(), player, tv) + 1)
        keep(tag)
        last = tag
        return tag
    }
}
