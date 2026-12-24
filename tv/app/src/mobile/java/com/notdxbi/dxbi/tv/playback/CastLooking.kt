package com.notdxbi.dxbi.tv.playback

import org.json.JSONObject

/**
 * From one video on the TV to another: the page looks for the next episode, for another stream, or for one in place of a video
 * that failed, and the screen keeps showing the video before (`CastSessionSpec.lean`, "Looking for the next episode or another
 * quality"). It's over once: the stream comes ([arrived]), or it's [calledOff]. A look that failed stays until then, for the
 * viewer to read why and to ask again. Main thread only.
 */
class CastLooking(
    val kind: CastTransition.Kind,
    /** The video before */
    val state: CastSessionState,
    val ask: Ask,
    private val host: Host,
) : TransitionHost {
    /** What to ask the page for again: after the video of [stream], at [placeMs] of [durationMs], its next episode or the stream at [link] */
    class Ask(val stream: JSONObject, val placeMs: Long, val durationMs: Long, val link: String?)

    interface Host {
        /** Does [what] in [ms]; the answer calls it off */
        fun later(ms: Long, what: () -> Unit): () -> Unit
        /** The page still looks, though the 10 s are over */
        fun stillAsked(token: Int): Boolean
        /** The page needn't look any more */
        fun cancel(token: Int)
        /** The video before is let go of: the TV had it waiting */
        fun stopTv()
        fun changed()
    }

    var token = 0
        private set
    var step = CastTransition.Step.LOOKING
        private set
    var over = false
        private set
    /** The page opens the video before once more first, which then isn't sent to the TV: it's only asked what comes after it */
    var reopens = false
    private var came = false
    private var limit: (() -> Unit)? = null

    /** The page still looks */
    val active get() = !over && step != CastTransition.Step.FAILED

    val shown get() = CastTransition(kind, step, error = if (step == CastTransition.Step.FAILED) why else null)

    private val why = when (kind) {
        CastTransition.Kind.NEXT -> "Couldn't find a stream for the next episode"
        CastTransition.Kind.STREAM -> "That stream isn't answering right now"
        CastTransition.Kind.SPARE -> "The TV couldn't play this stream, and no other one was found"
    }

    /** The page is asked, as [token] */
    fun asked(token: Int) {
        this.token = token
        limit = host.later(LIMIT_MS) { fail(); host.cancel(token) }
    }

    override val waitsOn get() = true

    override fun dismissTransition(seamless: Boolean) {
        if (!active) return
        // (not a failure while the page still looks: `failed`)
        if (seamless || host.stillAsked(token)) {
            step = CastTransition.Step.STILL_LOOKING
            host.changed()
        } else fail()
    }

    /** Only a video for the phone could come this way, and what plays there calls this off first */
    override fun launchNext(token: Int, json: String) = error("a video for the phone while the TV waits for one")

    private fun fail() {
        if (!active) return
        step = CastTransition.Step.FAILED
        limit?.invoke()
        host.stopTv()
        host.changed()
    }

    /** The stream is there. False: too late, and it never starts (`lateStreamNeverStarts`). */
    fun arrived(): Boolean {
        if (!active) return false
        end()
        came = true
        return true
    }

    /** The video that came is on its way as [coming]. The TV has the one before until then, and nobody else would take it off (`theVideoBeforeIsLetGoOf`). */
    fun followedBy(coming: CastComing) { if (came) coming.unlessSent(host::stopTv) }

    /** By the viewer, by another play, by another profile, or by the connection that ended */
    fun calledOff() {
        if (over) return
        val looked = active
        end()
        if (!looked) return
        host.cancel(token)
        host.stopTv()
    }

    /** The same look once more, as one of its own (`askedAgainIsALookOfItsOwn`); null while this one hasn't failed */
    fun again(): CastLooking? = anew(kind, ask)

    /**
     * Another stream after this look failed, or the one that failed once more (`chosenAfterAFailure`). Null after a next episode
     * that wasn't found: the streams there are belong to the one that is over.
     */
    fun again(link: String): CastLooking? =
        if (kind == CastTransition.Kind.NEXT || state.extras.streams.none { it.link == link }) null
        else anew(CastTransition.Kind.STREAM, Ask(ask.stream, ask.placeMs, ask.durationMs, link))

    /** (The page has left that video, so it opens it once more, to know what comes after it) */
    private fun anew(kind: CastTransition.Kind, ask: Ask): CastLooking? =
        if (over || step != CastTransition.Step.FAILED) null else CastLooking(kind, state, ask, host).also { it.reopens = true }

    /** What the screen shows of it. A look that failed can't be asked again while the connection is [down], so that comes first. */
    fun seen(down: Boolean): CastSessionState = if (down && !active) state.suspended() else state

    private fun end() {
        over = true
        limit?.invoke()
    }

    companion object {
        /** From the start of the look */
        const val LIMIT_MS = 25_000L
    }
}
