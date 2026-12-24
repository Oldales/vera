package com.notdxbi.dxbi.tv.playback

/** The phone in between a video and the TV (CastRelay.kt), as the rest of casting sees it */
interface CastThrough {
    val url: String
    /** How often the TV asked for the video from its start: once for each load it takes up */
    val asked: Int
    /** The sound of the file it sends, a [CastAudio.id] */
    val sound: String?
    /** The kind of the last thing that went wrong with a part the TV wanted, for the problem log */
    val failed: String?
    fun stop()
}

/**
 * The relays of one playback (`CastSessionSpec.lean`, "The phone in between"). None stops when a load is sent or fails: the
 * TV can still be reading the one before, and going back needs it. Once the newest load is seen playing all but its own
 * stop, and at the end all do.
 */
class CastRelays<R : Any>(private val stop: (R) -> Unit) {
    /** What the loads since the last one seen playing go through, that one's first (null: the video's own link) */
    private val loads = ArrayList<R?>()
    private val running = ArrayList<R>()

    /** The relay of the last load seen playing, to go back to. Before the first picture: of the first load. */
    val before: R? get() = loads.firstOrNull()
    /** The relay of the newest load, which a change of subtitles keeps (`subtitlesKeepTheSoundChosen`) */
    val newest: R? get() = loads.lastOrNull()

    /** A load is sent, through [relay] or (null) from the video's own link */
    fun sent(relay: R?) {
        loads += relay
        if (relay != null && running.none { it === relay }) running += relay
    }

    /** One the phone found while the TV is reconnecting: it's sent once that's back, and stops with the cast if not (`heldRelayStopsWithTheCast`) */
    fun found(relay: R) { running += relay }

    /** The newest load is seen playing */
    fun playing() {
        if (loads.isEmpty()) return
        val own = loads.last()
        loads.clear()
        loads += own
        stopAllBut(own)
    }

    /** The cast is over, however it ended */
    fun ended() {
        loads.clear()
        stopAllBut(null)
    }

    private fun stopAllBut(own: R?) {
        val others = running.filter { it !== own }
        running.removeAll { it !== own }
        others.forEach(stop)
    }
}
