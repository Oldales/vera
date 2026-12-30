package com.notdxbi.dxbi.tv.playback

import android.content.Context

/**
 * Vera: the phone player's touch gestures (PlayerGestures.kt), each switched on or off in Vera
 * settings → Player and kept on this phone. Brightness, double tap to skip and hold for 2x start on;
 * the others start off. A tap always shows or hides the controls (there's no hidden pause in the middle).
 * Also kept here: whether Continue Watching plays the stream it played last time (Stremio.veraResume).
 */
object VeraGestures {
    class Gesture(val key: String, val label: String, val description: String, val default: Boolean)

    val REPLAY_SUBS = Gesture(
        "replaySubs", "Subtitles on jump back",
        "Turns subtitles on for a moment after jumping back 10 seconds, then off again. Your saved choice doesn't change.",
        true,
    )

    val ALL = listOf(
        Gesture("brightness", "Brightness", "Slide up or down on the left of the video.", true),
        Gesture("volume", "Volume", "Slide up or down on the right of the video.", false),
        Gesture("doubleTap", "Double tap to skip", "On the left or right of the video, 10 seconds a tap (keep tapping for more).", true),
        Gesture("seek", "Slide to seek", "Sideways across the video; where it'll land shows until you let go.", false),
        Gesture("hold", "Hold for 2x", "Hold the video to play it at 2x; slide while holding for 1.25x to 4x.", true),
        Gesture("pinch", "Pinch to fill", "Pinch out to fill the screen, in to see the whole picture.", false),
        // (not a gesture: a player switch kept with them, in the same list)
        REPLAY_SUBS,
        Gesture("resumeSame", "Continue Watching: same stream", "Plays the stream you watched it with last time, straight away, as Stremio does. Off: it looks for streams again, as Play does.", true),
    )

    private fun prefs(context: Context) = context.getSharedPreferences("vera-player", Context.MODE_PRIVATE)

    fun on(context: Context, key: String): Boolean =
        prefs(context).getBoolean("gesture.$key", ALL.firstOrNull { it.key == key }?.default ?: false)

    fun set(context: Context, key: String, on: Boolean) = prefs(context).edit().putBoolean("gesture.$key", on).apply()

    fun state(context: Context): Map<String, Boolean> = ALL.associate { it.key to on(context, it.key) }

    // The gestures guide (VeraGestureGuide): shown once on this phone, the first time a video plays with a gesture
    // on; Settings → Player's "Show the gestures again" brings it back for the next video
    fun guideSeen(context: Context): Boolean = prefs(context).getBoolean("guide.seen", false)

    fun guideDone(context: Context) = prefs(context).edit().putBoolean("guide.seen", true).apply()

    fun guideAgain(context: Context) = prefs(context).edit().putBoolean("guide.seen", false).apply()
}
