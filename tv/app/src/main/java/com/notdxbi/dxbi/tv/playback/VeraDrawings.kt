package com.notdxbi.dxbi.tv.playback

/**
 * Vera: drawings on their way to the screen, each with the moment it shows (`step` in `vera/proofs/SubtitleStageSpec.lean`):
 * never before its frame of the video, and never once a later one is due. One thread makes them, another shows them, and
 * those that are done are used again, as they're as big as the screen.
 */
internal class VeraDrawings<P : Any>(private val most: Int = 5) {
    private class Due<P>(val drawing: P?, val shownNs: Long)

    private val waiting = ArrayDeque<Due<P>>()
    private val done = ArrayDeque<P>()
    private var out = 0
    private var now: P? = null
    /** The one before: the screen may still be reading it */
    private var before: P? = null
    private var over = false

    /** Whether another may be made: one is on screen, one just was, and the others are on their way */
    fun room(nowNs: Long): Boolean = synchronized(this) {
        // (nothing takes them when the app isn't on screen: of those that are due only the last still counts)
        while (waiting.size > 1 && waiting[1].shownNs <= nowNs) free(waiting.removeFirst().drawing)
        out < most
    }
    /** Whether any has yet to show */
    val more: Boolean get() = synchronized(this) { waiting.isNotEmpty() }

    /** [drawing] (null: nothing to see) shows from [shownNs] on. It takes the place of any for the same moment or later.
     * False once it's all [over]. */
    fun put(drawing: P?, shownNs: Long): Boolean = synchronized(this) {
        if (over) return false
        while (waiting.isNotEmpty() && waiting.last().shownNs >= shownNs) free(waiting.removeLast().drawing)
        waiting.addLast(Due(drawing, shownNs))
        if (drawing != null) out++
        true
    }

    /** What's on screen at [nowNs] */
    fun at(nowNs: Long): P? = synchronized(this) {
        var new: Due<P>? = null
        while (waiting.isNotEmpty() && waiting.first().shownNs <= nowNs) {
            // (never on screen, so free at once)
            free(new?.drawing)
            new = waiting.removeFirst()
        }
        if (new != null) {
            free(before)
            before = now
            now = new.drawing
        }
        now
    }

    /** One that's no longer needed, to draw on */
    fun spare(): P? = synchronized(this) { done.removeFirstOrNull() }

    /** Nothing shows from now on. All there was, to let go of. */
    fun end(): List<P> = synchronized(this) {
        over = true
        (waiting.map { it.drawing } + done + now + before).filterNotNull().also {
            waiting.clear()
            done.clear()
            now = null
            before = null
        }
    }

    private fun free(drawing: P?) {
        if (drawing == null) return
        out--
        done.addLast(drawing)
    }
}
