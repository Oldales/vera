package front

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** What is said in a subtitle file, and when: the iPhone's own reader */
class SyncTextTest {
    private fun read(text: String) = read(text.encodeToByteArray())
    private fun read(file: ByteArray) = SyncText.read(file).map { "${it.from} ${it.to} ${it.text.replace('\n', '/')}" }

    @Test
    fun srt() {
        val plain = "1\n00:00:01,500 --> 00:00:03,000\nHello <i>there</i>\nyou\n\n2\n01:00:04,000 --> 01:00:05,250\n- Yes.\n"
        val want = listOf("1.5 3.0 Hello there/you", "3604.0 3605.25 - Yes.")
        assertEquals(want, read(plain))
        assertEquals(want, read(plain.replace("\n", "\r\n")))
        assertEquals(want, read(plain.replace("\n", "\r")))
        assertEquals(want, read(byteArrayOf(0xEF.toByte(), 0xBB.toByte(), 0xBF.toByte()) + plain.encodeToByteArray()))
    }

    /** No empty row between two lines, one in the middle of a line, a number for words, a line that ends before it starts */
    @Test
    fun rowsThatArentWhereTheyBelong() {
        assertEquals(
            listOf("1.0 2.0 One", "3.0 4.0 Two//more", "5.0 6.0 42"),
            read(
                "1\n00:00:01,000 --> 00:00:02,000\nOne\n2\n00:00:03,000 --> 00:00:04,000\nTwo\n\nmore\n\n" +
                    "3\n00:00:05,000 --> 00:00:06,000\n42\n\n4\n00:00:09,000 --> 00:00:08,000\nNo\n",
            ),
        )
    }

    @Test
    fun webVtt() {
        assertEquals(
            listOf("1.0 2.5 Hello", "62.0 63.0 Bye"),
            read(
                "WEBVTT\n\nNOTE made up\n\nfirst\n00:01.000 --> 00:02.500 line:80% align:center\n<v Ann>Hello\n\n" +
                    "second\n00:01:02.000 --> 00:01:03.000\nBye\n",
            ),
        )
    }

    @Test
    fun assWithoutItsSigns() {
        val ass = """
            [Script Info]
            ScriptType: v4.00+
            [Events]
            Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
            Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\i1}Well, now{\i0}\Nyou
            Comment: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Not shown
            Dialogue: 0,0:00:03.00,0:00:04.00,Sign,,0,0,0,,{\pos(10,20)}EXIT
            Dialogue: 0,0:00:03.00,0:00:04.00,Sign,,0,0,0,,{\p1}m 0 0 l 10 10
            Dialogue: 0,1:00:05.50,1:00:06.00,Default,,0,0,0,,Bye
        """.trimIndent()
        assertEquals(listOf("1.0 2.0 Well, now/you", "3605.5 3606.0 Bye"), read(ass))
    }

    /** "Dialogue:" is a word like any other in the other two */
    @Test
    fun aLineThatLooksLikeAss() {
        assertEquals(listOf("1.0 2.0 Dialogue: none"), read("1\n00:00:01,000 --> 00:00:02,000\nDialogue: none\n"))
    }

    /** Some files say a line again each time a sign beside it comes or goes */
    @Test
    fun aLineInPartsIsOne() {
        assertEquals(
            listOf("1.0 3.0 Hello", "9.0 10.0 Hello"),
            read("1\n00:00:01,000 --> 00:00:02,000\nHello\n\n2\n00:00:02,000 --> 00:00:03,000\nHello\n\n3\n00:00:09,000 --> 00:00:10,000\nHello\n"),
        )
    }

    @Test
    fun olderAlphabets() {
        val text = "1\n00:00:01,000 --> 00:00:02,000\n\u00c7a va\n"
        val want = listOf("1.0 2.0 \u00c7a va")
        assertEquals(want, read(ByteArray(text.length) { text[it].code.toByte() }))
        val low = byteArrayOf(0xFF.toByte(), 0xFE.toByte()) + ByteArray(text.length * 2) { (text[it / 2].code shr (8 * (it % 2))).toByte() }
        assertEquals(want, read(low))
        assertEquals(want, read(ByteArray(low.size) { low[it xor 1] }))
    }

    @Test
    fun whatIsNoSubtitleFile() {
        for (text in listOf("", "<html>Not found</html>", "PK\u0003\u0004", "-->", "a --> b\nc")) assertTrue(read(text).isEmpty(), text)
        assertTrue(read(byteArrayOf(0xFF.toByte(), 0xFE.toByte())).isEmpty())
        assertTrue(read(byteArrayOf(0xFF.toByte(), 0xFE.toByte(), 0)).isEmpty())
    }
}
