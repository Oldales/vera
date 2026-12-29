package com.notdxbi.dxbi.tv

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import com.notdxbi.dxbi.tv.diagnostics.VeraExit
import com.notdxbi.dxbi.tv.playback.BorrowRules
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** A borrowed sound that brings the player down (`BorrowAudioSpec.lean`, section 8) */
class VeraExitTest {
    @Test
    fun onlyTheSoundsOwnFailureGoesOnWithTheVideos() {
        fun fault(plays: Boolean = true, renderer: Boolean = false, sound: Boolean = false, unexpected: Boolean = false) = BorrowRules.itsFault(plays, renderer, sound, unexpected)
        assertTrue(fault(renderer = true, sound = true))
        assertTrue(fault(unexpected = true))
        assertFalse("the picture's decoder", fault(renderer = true))
        assertFalse("the connection", fault())
        assertFalse("the video's own sound plays", fault(plays = false, renderer = true, sound = true, unexpected = true))
    }

    @Test
    fun itComesBackUnlessTheAppCrashedOnIt() {
        assertTrue(BorrowRules.comesBack(saved = true, has = false, marked = false, crashed = false))
        assertTrue("closed by the viewer", BorrowRules.comesBack(saved = true, has = false, marked = true, crashed = false))
        assertFalse(BorrowRules.comesBack(saved = true, has = false, marked = true, crashed = true))
        assertFalse("the film has it", BorrowRules.comesBack(saved = true, has = true, marked = false, crashed = false))
    }

    @Test
    fun whichEndsAreCrashes() {
        val front = ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
        val behind = ActivityManager.RunningAppProcessInfo.IMPORTANCE_CACHED
        for (r in listOf(ApplicationExitInfo.REASON_CRASH, ApplicationExitInfo.REASON_CRASH_NATIVE, ApplicationExitInfo.REASON_ANR)) assertTrue(VeraExit.isCrash(r, behind))
        assertTrue(VeraExit.isCrash(ApplicationExitInfo.REASON_LOW_MEMORY, front))
        assertFalse("cleared away behind another app", VeraExit.isCrash(ApplicationExitInfo.REASON_LOW_MEMORY, behind))
        assertFalse("swiped away", VeraExit.isCrash(ApplicationExitInfo.REASON_USER_REQUESTED, front))
    }

    @Test
    fun aCrashIsKeptWithoutItsWords() {
        val said = VeraExit.where(IllegalStateException("https://example.org/secret", java.io.IOException("private")))
        assertTrue(said, said.startsWith("java.lang.IllegalStateException\n  com.notdxbi.dxbi.tv.VeraExitTest.") && "caused by java.io.IOException" in said)
        assertFalse("secret" in said || "private" in said)
    }

    @Test
    fun theWordsOfANativeTrace() {
        fun bytes(s: String) = s.toByteArray()
        val trace = byteArrayOf(1, 2) + bytes("SIGSEGV") + 0 + bytes("ab") + 0 + bytes("libffmpegJNI.so") + 7 + bytes("libffmpegJNI.so") + 0 + bytes("https://example.org/x") + 0
        assertEquals("SIGSEGV\nlibffmpegJNI.so\n", VeraExit.words(trace))
    }
}
