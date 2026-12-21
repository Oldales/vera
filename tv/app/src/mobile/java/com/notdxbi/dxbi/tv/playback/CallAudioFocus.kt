package com.notdxbi.dxbi.tv.playback

import android.content.Context
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.annotation.RequiresApi
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer

internal data class FocusDecision(val manage: Boolean, val pause: Boolean)

// CallAudioFocusSpec.lean. Unknown modes keep the normal Media3 focus policy.
internal fun callFocusDecision(previouslyInCall: Boolean?, mode: Int): FocusDecision {
    val inCall = when (mode) {
        AudioManager.MODE_IN_CALL, AudioManager.MODE_IN_COMMUNICATION,
        AudioManager.MODE_CALL_REDIRECT, AudioManager.MODE_COMMUNICATION_REDIRECT -> true
        else -> false
    }
    return FocusDecision(manage = !inCall, pause = previouslyInCall == false && inCall)
}

/** Phone only. Leave routing, volume and ownership of the call to Android. */
internal class CallAudioFocus(
    private val mode: () -> Int,
    private val pause: () -> Unit,
    private val manage: (Boolean) -> Unit,
    private val start: () -> Unit,
    observe: (() -> Unit) -> (() -> Unit),
) {
    @UnstableApi
    constructor(context: Context, player: ExoPlayer) : this(
        mode = { context.getSystemService(AudioManager::class.java).mode },
        pause = player::pause,
        manage = { player.setAudioAttributes(player.audioAttributes, it) },
        start = player::play,
        observe = { observeMode(context, it) },
    )

    private var inCall: Boolean? = null
    private var released = false
    private val unsubscribe = observe(::refresh)

    init {
        refresh()
    }

    // Consume a pending call transition before Play, even between legacy mode samples.
    fun play() {
        if (released) return
        refresh()
        start()
    }

    private fun refresh() {
        if (released) return
        val decision = callFocusDecision(inCall, mode())
        // PlayerActivity builds ExoPlayer with automatic focus enabled.
        val wasManaged = inCall != true
        inCall = !decision.manage
        if (wasManaged == decision.manage) return
        // Otherwise removing focus suppression can restart a video interrupted by a call.
        if (decision.pause) pause()
        manage(decision.manage)
    }

    fun release() {
        if (released) return
        released = true
        unsubscribe()
    }
}

private fun observeMode(context: Context, refresh: () -> Unit): () -> Unit {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) return listenForMode(context, refresh)
    // Android 7–11 have no mode listener. Only sample while this player exists.
    val handler = Handler(Looper.getMainLooper())
    val tick = object : Runnable {
        override fun run() {
            handler.postDelayed(this, 1000)
            refresh()
        }
    }
    handler.postDelayed(tick, 1000)
    return { handler.removeCallbacks(tick) }
}

@RequiresApi(Build.VERSION_CODES.S)
private fun listenForMode(context: Context, refresh: () -> Unit): () -> Unit {
    val audio = context.getSystemService(AudioManager::class.java)
    val listener = AudioManager.OnModeChangedListener { refresh() }
    audio.addOnModeChangedListener(context.mainExecutor, listener)
    return { audio.removeOnModeChangedListener(listener) }
}
