package com.notdxbi.dxbi.tv.playback

import android.media.AudioManager
import org.junit.Assert.assertEquals
import org.junit.Test

class CallAudioFocusTest {
    @Test fun playBeforeModeNotificationTakesPriorityAndReleaseIgnoresQueuedUpdates() {
        var mode = AudioManager.MODE_NORMAL
        val events = mutableListOf<String>()
        lateinit var notifyMode: () -> Unit
        val focus = CallAudioFocus(
            mode = { mode },
            pause = { events.add("pause") },
            manage = { events.add("focus=$it") },
            start = { events.add("play") },
            observe = { notifyMode = it; { events.add("detach") } },
        )
        mode = AudioManager.MODE_IN_COMMUNICATION
        focus.play()
        notifyMode()
        assertEquals(listOf("pause", "focus=false", "play"), events)
        events.clear()
        mode = AudioManager.MODE_NORMAL
        notifyMode()
        assertEquals(listOf("focus=true"), events)
        events.clear()
        mode = AudioManager.MODE_IN_CALL
        notifyMode()
        notifyMode()
        assertEquals(listOf("pause", "focus=false"), events)
        events.clear()
        focus.release()
        mode = AudioManager.MODE_NORMAL
        notifyMode()
        focus.play()
        focus.release()
        assertEquals(listOf("detach"), events)
    }

    @Test fun opensDuringCallWithoutTakingFocus() {
        for (mode in listOf(AudioManager.MODE_IN_COMMUNICATION, AudioManager.MODE_IN_CALL,
            AudioManager.MODE_CALL_REDIRECT, AudioManager.MODE_COMMUNICATION_REDIRECT)) {
            assertEquals(FocusDecision(manage = false, pause = false), callFocusDecision(null, mode))
        }
    }

    @Test fun ordinaryModesKeepMediaFocusIncludingAfterHangup() {
        for (mode in listOf(AudioManager.MODE_NORMAL, AudioManager.MODE_RINGTONE,
            AudioManager.MODE_CALL_SCREENING, AudioManager.MODE_INVALID, 99)) {
            for (previous in listOf(null, false, true)) {
                assertEquals(FocusDecision(manage = true, pause = false), callFocusDecision(previous, mode))
            }
        }
    }

    @Test fun incomingCallPausesOnceAndManualPlaySurvivesModeUpdates() {
        assertEquals(FocusDecision(false, true), callFocusDecision(false, AudioManager.MODE_IN_COMMUNICATION))
        assertEquals(FocusDecision(false, false), callFocusDecision(true, AudioManager.MODE_IN_COMMUNICATION))
        assertEquals(FocusDecision(false, false), callFocusDecision(true, AudioManager.MODE_IN_CALL))
    }
}
