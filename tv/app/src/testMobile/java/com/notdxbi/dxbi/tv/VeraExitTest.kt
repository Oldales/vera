package com.notdxbi.dxbi.tv

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import com.notdxbi.dxbi.tv.diagnostics.VeraExit
import com.notdxbi.dxbi.tv.diagnostics.VeraTombstone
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

    private fun number(n: Long): ByteArray {
        var left = n
        val out = java.io.ByteArrayOutputStream()
        while (left and 127L.inv() != 0L) { out.write(((left and 127) or 128).toInt()); left = left ushr 7 }
        out.write(left.toInt())
        return out.toByteArray()
    }
    private fun n(id: Int, value: Long) = number((id shl 3).toLong()) + number(value)
    private fun m(id: Int, vararg parts: ByteArray) = parts.fold(ByteArray(0), ByteArray::plus).let { number((id shl 3 or 2).toLong()) + number(it.size.toLong()) + it }
    private fun s(id: Int, text: String) = m(id, text.toByteArray())
    private fun frame(at: Long, file: String, function: String = "", offset: Long = 0) = m(4, n(1, at), n(2, 0x7f00L), s(4, function), n(5, offset), s(6, file), s(8, "0123456789abcdef"))
    private fun thread(id: Long, name: String, vararg frames: ByteArray) = m(16, n(1, id), m(2, n(1, id), s(2, name), m(3, s(1, "x0"), n(2, -1)), *frames))

    @Test
    fun aNativeCrashTellsOfTheThreadItWasOn() {
        val trace = s(2, "print") + n(5, 100) + n(6, 777) + m(10, n(1, 11), s(2, "SIGSEGV"), n(3, 1), s(4, "SEGV_MAPERR"), n(8, 1), n(9, 0x18)) +
            s(14, "https://example.org/secret") + m(15, s(1, "null pointer dereference")) +
            thread(5, "DefaultDispatch", frame(1, "/apex/libc.so", "syscall", 28)) +
            thread(6, "VeraSync", frame(0x20, "/data/app/~~x==/base.apk!libffmpegJNI.so", "swr_convert", 4)) +
            thread(777, "ExoPlayer:Playb", frame(0x1234, "/data/app/~~x==/base.apk!libffmpegJNI.so", "avcodec_send_packet", 12), frame(0x99, "/apex/libart.so")) +
            m(18, s(1, "https://example.org/log"))
        assertEquals(
            """
            SIGSEGV SEGV_MAPERR at 0x18
            cause: null pointer dereference
            CRASHED thread ExoPlayer:Playb
              base.apk!libffmpegJNI.so 0x1234 avcodec_send_packet+12 (01234567)
              libart.so 0x99
            thread VeraSync
              base.apk!libffmpegJNI.so 0x20 swr_convert+4 (01234567)
            """.trimIndent(),
            VeraTombstone.read(trace)?.trimEnd(),
        )
        for (cut in 0 until trace.size) VeraTombstone.read(trace.copyOf(cut)) // (half a file never brings Vera down)
        assertEquals(null, VeraTombstone.read("not such a file at all".toByteArray()))
    }

    @Test
    fun oneThatStoppedAnsweringTellsOfTheMainThread() {
        val text = "Cmd line: vera\n\n\"Signal Catcher\" daemon\n  at a.b\n\n\"main\" prio=5\n  at c.d(File.kt:3)\n\n\"other\" prio=5\n  at e.f"
        assertEquals("\"main\" prio=5\n  at c.d(File.kt:3)", VeraExit.mainThread(text.lineSequence()))
    }
}
