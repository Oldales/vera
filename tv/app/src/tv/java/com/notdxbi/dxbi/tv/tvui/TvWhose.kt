package com.notdxbi.dxbi.tv.tvui

/**
 * Whose pages these are. Stremio's own word of who is watching and the answer to a pick on this TV come in any order;
 * the pages begin anew once ([anew]; its `other`: what the last viewer did goes too).
 * vera/proofs/TvNavSpec.lean, "Whose pages these are".
 */
internal class TvWhose(private val anew: (other: Boolean) -> Unit) {
    /** (null before the first) */
    private var who: String? = null
    private var times = 0

    /** How it was when somebody was picked: the answer comes later */
    class At(val who: String?, val times: Int)

    fun now() = At(who, times)

    /** Stremio says [viewer] is watching, also when it wasn't chosen here. */
    fun seen(viewer: String) {
        if (viewer == who) return
        val first = who == null
        who = viewer
        if (!first) begin(other = true)
    }

    /** Signed out, or another account: every account's main viewer has the same id, so that alone doesn't tell. */
    fun left(viewer: String?) {
        who = viewer
        begin(other = true)
    }

    /** [viewer] was picked and is in; [at] is from when it was pressed. */
    fun picked(viewer: String, at: At) {
        who = viewer
        if (times == at.times) begin(other = at.who != viewer)
    }

    private fun begin(other: Boolean) {
        times++
        anew(other)
    }
}
