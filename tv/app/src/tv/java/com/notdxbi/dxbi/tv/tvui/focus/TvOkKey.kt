package com.notdxbi.dxbi.tv.tvui.focus

/**
 * OK on one control: a press when it's let go, a hold after [HOLD_MS]. One push does one thing at most: a hold is never
 * a press as well, a key kept down doesn't repeat, and letting go where it wasn't pushed (a layer opened, the ring
 * moved) does nothing (vera/proofs/TvNavSpec.lean, one_push_one_act).
 */
data class TvOkKey(val down: String? = null, val fired: Boolean = false) {

    sealed interface Act {
        data class Press(val id: String) : Act
        data class Hold(val id: String) : Act
    }

    fun push(id: String) = TvOkKey(down = id)

    /** [HOLD_MS] passed. [holds]: the control has something to do on a hold. */
    fun time(holds: Boolean): Pair<TvOkKey, Act?> =
        if (down == null || fired || !holds) this to null else copy(fired = true) to Act.Hold(down)

    fun up(): Pair<TvOkKey, Act?> = TvOkKey() to down?.takeIf { !fired }?.let { Act.Press(it) }

    companion object {
        const val HOLD_MS = 480L
    }
}
