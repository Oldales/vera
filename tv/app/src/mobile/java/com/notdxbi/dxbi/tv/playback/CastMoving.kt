package com.notdxbi.dxbi.tv.playback

/**
 * Whether the TV really plays a load (`CastLoadSpec.lean`, "PLAYING isn't playing"). A TV can say PLAYING seconds before
 * its first picture, or just before it gives up on the video, so what counts is that its place moved on a second. A pause on
 * the way takes nothing away. A jump doesn't count: a seek, wherever it was asked for, or a TV that starts at the nearest
 * whole picture. The measuring then starts over from there.
 */
data class CastMoving(
    /** It was seen playing, and stays so whatever comes later */
    val seen: Boolean = false,
    private val startMs: Long = 0,
    private val last: Look? = null,
) {
    /**
     * What the TV says, heard at [atMs]. [placeMs] is its own word: the SDK's approximate position goes on by itself once
     * the TV has said PLAYING, picture or not.
     */
    data class Look(val placeMs: Long, val atMs: Long, val playing: Boolean, val speed: Double = 1.0)

    fun look(now: Look): CastMoving = when {
        seen -> this
        last == null || !wentOn(last, now) -> CastMoving(startMs = now.placeMs, last = now)
        else -> copy(last = now, seen = startMs + ENOUGH_MS <= now.placeMs)
    }

    /** A seek asked for on the phone: where the TV is next is where the measuring starts */
    fun jump(): CastMoving = if (seen) this else CastMoving()

    /** It stood still, or played: no further than there was time for */
    private fun wentOn(from: Look, to: Look): Boolean = to.placeMs == from.placeMs ||
        from.playing && from.placeMs <= to.placeMs && to.placeMs - from.placeMs <= (to.atMs - from.atMs + LATE_MS) * from.speed

    private companion object {
        const val ENOUGH_MS = 1_000L
        /** How much longer than the one before a status can take to arrive */
        const val LATE_MS = 500L
    }
}
