package com.notdxbi.dxbi.tv.playback

import org.json.JSONObject

/**
 * A playback on its way to the TV: a device is chosen for it, its file is looked into, or the viewer still chooses its
 * subtitles. It's over once, in one of three ways: the TV gets it ([sent]), it's [calledOff], or another playback takes its
 * place in the page ([replaced]). What was started for it ends either way, and [close] tells the page that nothing plays,
 * only when it's called off (`CastSessionSpec.lean`, `calledOffClosesOnce`). Main thread only.
 */
class CastComing(
    val playbackId: String,
    /** What the page handed over. What it finds out later goes in too, so whatever is made of it has that. */
    val stream: JSONObject,
    /** It comes from the phone's player, which plays on until the TV has it */
    val fromPlayer: Boolean = false,
    private val close: () -> Unit = {},
) {
    /**
     * What it still waits for before it's sent: the viewer's subtitles, one they'd want from an addon that is slow (when nobody
     * is asked), or the connection, which dropped
     */
    enum class Need { SUBTITLES, SLOW_SUBTITLE, CONNECTION }

    /** What the screen shows meanwhile. Null while there's nothing to show: a device or subtitles are being chosen. */
    var state: CastSessionState? = null
    var extras = CastExtras.of(stream)
    /** Of all there were: the same video cast again is another one */
    val number = ++count
    /** The subtitle the viewer chose for it. Null: nobody was asked. */
    var chosen: CastChoice? = null
    /** They tapped that very one, or it showed on the phone. Else it's the one that was marked as the best. */
    var picked = false
    /** They had moved it by hand on the phone: the timing stays theirs */
    var held = false
    var over = false
        private set
    private var wasSent = false
    /** The screen the viewer chooses its subtitles on, while they do: without it nobody can any more (`startedOutlivesItsScreen`) */
    var askedOn: Any? = null
        private set
    private val undos = ArrayList<() -> Unit>()
    private val needs = HashSet<Need>()
    private var ready: (() -> Unit)? = null

    /** [undo] ends something that was started for this one; at once when it's over already */
    fun onEnd(undo: () -> Unit) { if (over) undo() else undos += undo }

    /** [undo] ends something that goes on only with a video that is sent; never after that */
    fun unlessSent(undo: () -> Unit) = onEnd { if (!wasSent) undo() }

    /** The viewer chooses its subtitles on [screen] */
    fun askOn(screen: Any) {
        if (over) return
        askedOn = screen
        waitFor(Need.SUBTITLES)
    }

    fun waitFor(need: Need) { if (!over) needs += need }
    fun waitsFor(need: Need) = need in needs
    fun got(need: Need) {
        if (need == Need.SUBTITLES) askedOn = null
        if (needs.remove(need)) knock()
    }

    /** There is something to send: [then] sends it, once nothing is waited for any more. Over by then, it finds that out itself. */
    fun whenReady(then: () -> Unit) { ready = then; knock() }

    private fun knock() {
        if (needs.isNotEmpty()) return
        ready?.let { ready = null; it() }
    }

    /** What the page found out meanwhile. True: there are more subtitles to choose from. */
    fun heard(command: JSONObject): Boolean {
        if (command.optString("cmd") == "subtitles") return CastSubtitleList.add(stream, command.optJSONArray("list")).isNotEmpty()
        if (command.optString("cmd") == "next") stream.put("next", command.opt("next"))
        if (command.optString("cmd") == "party") partyNow(stream, command)
        extras = extras.heard(command)
        return false
    }

    /** False: it was over already, and nothing happens */
    fun sent(): Boolean {
        if (over) return false
        wasSent = true
        return end()
    }
    fun replaced() = end()
    fun calledOff(): Boolean {
        if (!end()) return false
        close()
        return true
    }

    private fun end(): Boolean {
        if (over) return false
        over = true
        askedOn = null
        undos.forEach { it() }
        undos.clear()
        needs.clear()
        knock()
        return true
    }

    companion object {
        private var count = 0

        /** A watch party began, ended or has another host since the page handed over [stream] */
        fun partyNow(stream: JSONObject, command: JSONObject) {
            val on = command.optBoolean("on")
            stream.put("party", on).put("partyHost", on && command.optBoolean("host"))
        }
    }
}
