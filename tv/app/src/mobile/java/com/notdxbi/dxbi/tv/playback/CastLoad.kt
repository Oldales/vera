package com.notdxbi.dxbi.tv.playback

/**
 * One load sent to a Cast device: what its answers and statuses mean for the cast (`CastLoadSpec.lean`).
 * With a subtitle attached, a Cast device refuses a video whose host sends no CORS headers, so a load that never
 * played is sent once more without subtitles. One the phone converts (CastRelay.kt) is sent once more from its own link
 * first, also when it fails half-way: the phone can lose the Wi-Fi. A status about the load before this one says nothing about this one.
 */
class CastLoad(private val subtitles: Boolean, private val converted: Boolean = false) {
    enum class Event {
        ACCEPTED, REFUSED, CALLED_OFF, ACTIVE, PLAYING, ERROR, FINISHED, CANCELED, INTERRUPTED,
        /** The device had time to ask the phone for the converted video, and didn't */
        UNASKED,
    }
    enum class Step { NONE, DIRECT, WITHOUT_SUBTITLES, ENDED, STOPPED, FAILED }

    /** The device was seen playing this load */
    var played = false
        private set
    /** The device answered this load: until then its statuses and progress can be the video before's */
    var answered = false
        private set
    /** This load reached the device */
    var begun = false
        private set
    private var over = false

    fun on(event: Event): Step {
        if (over) return Step.NONE
        when (event) {
            Event.ACCEPTED -> { answered = true; begun = true }
            Event.ACTIVE -> begun = true
            Event.PLAYING -> { begun = true; if (answered) played = true }
            Event.REFUSED -> return end(failure())
            Event.CALLED_OFF -> return end(Step.STOPPED)
            Event.ERROR -> if (begun) return end(failure())
            Event.FINISHED -> if (begun) return end(Step.ENDED)
            Event.CANCELED -> if (begun) return end(Step.STOPPED)
            Event.INTERRUPTED -> if (answered) return end(Step.STOPPED)
            Event.UNASKED -> if (converted && !played) return end(failure())
        }
        return Step.NONE
    }

    private fun failure() = when {
        converted -> Step.DIRECT
        played -> Step.FAILED
        subtitles -> Step.WITHOUT_SUBTITLES
        else -> Step.FAILED
    }
    private fun end(step: Step): Step { over = true; return step }
}
