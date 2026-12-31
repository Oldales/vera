package front

import com.notdxbi.dxbi.tv.playback.SyncEar
import com.notdxbi.dxbi.tv.playback.SyncSpeech
import com.notdxbi.dxbi.tv.playback.speechWeights
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.json.JSONObject

/** Subtitles that sync themselves, as the iPhone's player asks for them: made-up talk, with a subtitle file that is off */
class SyncFrontTest {
    private val sync = SyncFront(speechWeights())

    private class Line(val from: Double, val to: Double)
    private val lines = ArrayList<Line>().apply {
        val random = Random(3)
        var at = 2.0
        while (at < MINUTES * 60) {
            val lasts = 1 + random.nextDouble() * 2
            add(Line(at, at + lasts))
            at += lasts + 0.6 + random.nextDouble().let { if (it > 0.8) it * 8 else it * 1.5 }
        }
    }

    private fun file(by: Double): ByteArray {
        fun time(s: Double) = (s * 1000).toLong().let { ms ->
            fun two(v: Long) = v.toString().padStart(2, '0')
            "${two(ms / 3600000)}:${two(ms / 60000 % 60)}:${two(ms / 1000 % 60)},${(ms % 1000).toString().padStart(3, '0')}"
        }
        return lines.withIndex().joinToString("\n") { (i, l) -> "${i + 1}\n${time(l.from + by)} --> ${time(l.to + by)}\nLine $i\n" }.encodeToByteArray()
    }

    /** A second of a voice-like buzz */
    private val buzz = FloatArray(SyncSpeech.RATE) { i ->
        val t = i / 16000.0
        var voice = 0.0
        for (k in 1..15) voice += sin(2 * PI * 130 * k * t + (20 / 3.0) * k * (1 - cos(2 * PI * 3 * t))) / k * (if (k in 4..6 || k in 9..10) 3.0 else 1.0)
        (0.08 * maxOf(0.0, sin(2 * PI * 2.5 * t)) * voice).toFloat()
    }

    /** The sound from [from] to [to] seconds, at 16 kHz in one channel, with a little noise as any film has */
    private fun sound(from: Double, to: Double): ShortArray {
        val random = Random(9)
        return ShortArray(((to - from) * SyncSpeech.RATE).toInt()) { i ->
            val t = from + i / 16000.0
            val line = lines.binarySearch { it.from.compareTo(t) }.let { if (it < 0) -it - 2 else it }
            val voice = if (line >= 0 && t < lines[line].to) buzz[i % buzz.size] else 0f
            ((voice + (random.nextFloat() - 0.5f) * 0.02f).coerceIn(-1f, 1f) * 32767).toInt().toShort()
        }
    }

    private fun hear(pieces: IntRange) {
        val from = maxOf(0.0, pieces.first * 5.0 - 2)
        sync.hear(pieces, (from * 1e6).toLong(), SyncSpeech.RATE, 1, sound(from, pieces.last * 5.0 + 5.3))
    }

    private fun silence(pieces: IntRange) = sync.hear(pieces, 0, SyncSpeech.RATE, 1, ShortArray(0))
    private fun step(now: Double, deaf: Boolean = false, why: String? = null) = JSONObject(sync.step(now, deaf, why)!!)
    private fun show(file: String = "a", picked: Boolean = false, others: String = "") =
        sync.show("""{"file":"$file","picked":$picked,"lang":"eng","spoken":"en","others":[$others]}""")

    @Test
    fun aFileThatIsOffIsPutRight() {
        assertNull(sync.step(0.0, false, null))
        show()
        assertEquals("LISTENING", step(0.0).getString("says"))
        assertNull(sync.next(0.0, PIECES, 4), "nothing is listened to before the file is there")
        assertEquals(listOf("a"), sync.wanted())
        assertTrue(sync.wanted().isEmpty(), "each once")
        sync.fetched("a", file(3.0))
        val got = HashSet<Int>()
        while (true) {
            val pieces = sync.next(60.0, PIECES, 4) ?: break
            assertTrue(pieces.count() <= 4 && pieces.all(got::add), "$pieces")
            hear(pieces)
        }
        // (sure after a few of them, it hears only the end of the stretch ahead)
        assertTrue(got.min() == 12 && got.max() >= 30 && got.size in 8..18, "$got")
        val now = step(62.0)
        assertEquals("FITS", now.getString("says"))
        assertEquals("a", now.getString("file"))
        assertEquals(3.0, now.getDouble("shift"), 0.25)
        assertEquals(1.0, now.getDouble("speed"))
        // on a network that counts what's loaded, the menu says why nothing more is heard
        assertEquals("COUNTED", step(62.0, why = "COUNTED").getString("says"))
        // − or +: it's the viewer's, and nothing is got until Reset
        sync.press()
        assertEquals("HELD", step(62.0, why = "COUNTED").getString("says"))
        assertTrue(step(62.0).getBoolean("held"))
        assertNull(sync.next(200.0, PIECES, 4))
        sync.again()
        assertFalse(step(62.0).getBoolean("held"))
        assertEquals(3.0, step(62.0).getDouble("shift"), 0.25)
        sync.off()
        assertNull(sync.step(62.0, false, null))
    }

    /** `together` in the proof: only pieces that are wanted, none that is done, no more than asked for */
    @Test
    fun severalPiecesInOneGo() {
        show()
        sync.wanted()
        sync.fetched("a", file(0.0))
        assertEquals(0..3, sync.next(0.0, PIECES, 4))
        assertEquals(0..0, sync.next(0.0, PIECES, 1))
        assertEquals(0..1, sync.next(0.0, 2, 4), "not past the end of the video")
        // nothing to hear at 2: it's done with, and what is got in one go stops before it
        silence(2..2)
        assertEquals(0..1, sync.next(0.0, PIECES, 4))
        silence(0..1)
        assertEquals(3..6, sync.next(0.0, PIECES, 4))
        // all the way: no further than it looks ahead
        var last = 0
        while (true) {
            val pieces = sync.next(0.0, PIECES, 4) ?: break
            silence(pieces)
            last = pieces.last
        }
        assertEquals(18, last)
        // another sound plays: what was silent is tried again
        sync.afresh()
        assertEquals(100..103, sync.next(500.0, PIECES, 4))
    }

    @Test
    fun whatCantBeHad() {
        show()
        sync.wanted()
        assertEquals("SILENT", step(0.0, deaf = true).getString("says"))
        sync.fetched("a", null)
        assertEquals("FEW", step(0.0).getString("says"))
        assertNull(sync.next(0.0, PIECES, 4))
        assertFailsWith<Throwable> { SyncFront(ByteArray(100)) }
    }

    /** Only files in the same language are read, and only when it's nearly time to compare them */
    @Test
    fun theOthersInItsLanguage() {
        val others = """{"file":"b","lang":"en","spoken":"en"},{"file":"c","lang":"fre","spoken":"fr"},{"file":"d","lang":"eng","spoken":"en"}"""
        show(others = others)
        assertEquals(listOf("a"), sync.wanted())
        sync.fetched("a", file(0.0))
        for (first in 0 until 20 step 4) hear(first..first + 3)
        assertEquals(listOf("b", "d"), sync.wanted())
        // the viewer's own pick stays, so there is nothing to compare it with
        sync.fetched("b", null)
        sync.fetched("d", null)
        show(file = "d", picked = true, others = others)
        assertTrue(sync.wanted().isEmpty())
    }

    private companion object {
        const val MINUTES = 12
        const val PIECES = MINUTES * 60 / SyncEar.PIECE_S
    }
}
