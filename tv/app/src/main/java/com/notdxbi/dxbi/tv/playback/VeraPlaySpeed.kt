package com.notdxbi.dxbi.tv.playback

/**
 * Vera: the speed one player plays at, for a phone's and a TV's controls alike: the one the viewer saved for the
 * title, or normal speed for everyone while a watch party is on. A party neither uses nor changes the saved speed,
 * which comes back when the party ends. The party's own small nudges (PlayerActivity's "rate") don't come through here.
 */
class VeraPlaySpeed(
    party: Boolean,
    private val saved: () -> Float?,
    private val save: (Float) -> Unit,
    private val set: (Float) -> Unit,
) {
    @Volatile
    var party: Boolean = party
        private set

    init {
        start()
    }

    private fun start() = set(if (party) 1f else saved() ?: 1f)

    /** The party started or ended (told again each time its people change: only a change counts) */
    fun party(on: Boolean) {
        if (on == party) return
        party = on
        start()
    }

    /** The speed menu's pick; false in a party, where nothing changes */
    fun pick(speed: Float): Boolean {
        if (party) return false
        set(speed)
        save(speed)
        return true
    }

    /** Holding the picture for a faster speed; false in a party */
    fun hold(speed: Float): Boolean {
        if (party) return false
        set(speed)
        return true
    }

    /** The finger lifted: back to [before], unless a party started meanwhile */
    fun release(before: Float) {
        if (!party) set(before)
    }

    companion object {
        /** What the speed menu says instead of its choices */
        const val PARTY_NOTE = "Everyone in a watch party watches at normal speed."
    }
}
