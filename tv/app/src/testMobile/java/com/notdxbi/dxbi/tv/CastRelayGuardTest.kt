package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.VeraMediaGuard
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.ServerSocket
import kotlin.concurrent.thread
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

/** Phone-only CastRelay guard test moved out of shared `BorrowAudioTest` so TV runs `BorrowAudioTest` too. */
class CastRelayGuardTest {

    @Test
    fun castSubtitleTimingChecksItsOwnConnectionBeforeReadingSound() {
        val asked = java.util.Collections.synchronizedList(ArrayList<String>())
        val server = ServerSocket(0)
        thread(isDaemon = true) {
            while (!server.isClosed) {
                val socket = try { server.accept() } catch (_: Exception) { break }
                thread(isDaemon = true) {
                    try {
                        socket.use {
                            val input = BufferedReader(InputStreamReader(socket.getInputStream()))
                            val line = input.readLine() ?: return@use
                            while (input.readLine().orEmpty().isNotEmpty()) Unit
                            asked += line.split(" ")[1]
                            val reply = "HTTP/1.1 302 Found\r\nLocation: /XXX/clip.mkv\r\nContent-Length: 0\r\n\r\n"
                            socket.getOutputStream().run { write(reply.toByteArray()); flush() }
                        }
                    } catch (_: Exception) {}
                }
            }
        }
        server.use {
            val file = CastRelay.fileOf("http://127.0.0.1:${server.localPort}/v", "test", VeraMediaGuard(JSONObject()))
            try {
                assertThrows(VeraMediaGuard.Blocked::class.java) { file.open() }
                assertEquals(listOf("/v"), asked.toList())
            } finally {
                file.close()
                file.release()
            }
        }
    }
}
