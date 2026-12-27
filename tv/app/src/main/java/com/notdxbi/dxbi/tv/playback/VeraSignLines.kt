package com.notdxbi.dxbi.tv.playback

import java.io.ByteArrayOutputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.zip.Deflater
import java.util.zip.Inflater

/** Vera: takes the lines of a file that libass draws, as the player reads them ([VeraSignStage]) */
interface VeraSignSink {
    /** Another track: its file's head (styles, the size it counts in) when its lines come one by one, else nothing */
    fun track(head: String?)
    /** A line of that track, as a video file holds it ([VeraSubtitleSigns.drawn]) */
    fun line(startMs: Long, lengthMs: Long, line: ByteArray)
    /** A whole file, by the name [VeraSignLines.keep] gave it */
    fun file(name: String)
    /** The player went somewhere else in the video: lines will come again */
    fun jumped()
}

/**
 * Vera: how a line for libass gets from where the file is read to where it's drawn. The player only passes on subtitles as
 * Media3 knows them, so it travels behind the words of one, packed: a fansub's drawings can be a hundred megabytes in all,
 * and the player keeps a minute of them. [take] takes it off again before Media3 draws.
 */
class VeraSignLines {
    private val files = ConcurrentHashMap<String, ByteArray>()

    /** Remembers a whole file; a video has a few at most */
    fun keep(file: ByteArray): String = file.contentHashCode().toString(36).also { files[it] = file }

    fun file(name: String): ByteArray? = files[name]

    companion object {
        private const val LINE = '\uE7A4'
        private const val PACKED = '\uE7A5'
        private const val FILE = '\uE7A6'
        private val MARKS = charArrayOf(LINE, PACKED, FILE)
        /** Shorter ones don't get smaller */
        private const val SHORT = 200
        // 15 bits a character, all of them ones that text can hold (half a surrogate pair isn't)
        private const val BITS = 15
        private const val FIRST = 0x100

        fun behind(words: String, line: ByteArray): String {
            val small = if (line.size > SHORT) deflate(line) else null
            return words + (if (small != null) PACKED else LINE) + letters(small ?: line)
        }

        /** A file's own text without the marks used here: no font has a letter for them anyway */
        fun clean(text: String): String = if (text.indexOfAny(MARKS) < 0) text else text.filter { it !in MARKS }

        fun behind(words: String, file: String): String = words + FILE + file

        /** Whether a line for libass travels behind this one */
        fun marked(text: CharSequence): Boolean = text.any { it in MARKS }

        /** [text] without what travels behind it, which goes to [sink]; null when there's nothing behind it */
        fun take(text: CharSequence, startMs: Long, lengthMs: Long, sink: VeraSignSink?): String? {
            val whole = text.toString()
            val at = whole.indexOfAny(MARKS)
            if (at < 0) return null
            if (sink != null) when (whole[at]) {
                FILE -> sink.file(whole.substring(at + 1))
                PACKED -> sink.line(startMs, lengthMs, inflate(bytes(whole, at + 1)))
                else -> sink.line(startMs, lengthMs, bytes(whole, at + 1))
            }
            return whole.substring(0, at)
        }

        /** The first letter says how many bytes the last ones hold less than they could */
        private fun letters(data: ByteArray): String {
            val out = StringBuilder(data.size * 8 / BITS + 2)
            val count = (data.size * 8 + BITS - 1) / BITS
            out.append((FIRST + (count * BITS / 8 - data.size)).toChar())
            var held = 0
            var bits = 0
            for (b in data) {
                held = held shl 8 or (b.toInt() and 0xFF)
                bits += 8
                if (bits >= BITS) {
                    bits -= BITS
                    out.append((FIRST + (held ushr bits)).toChar())
                    held = held and ((1 shl bits) - 1)
                }
            }
            if (bits > 0) out.append((FIRST + (held shl (BITS - bits))).toChar())
            return out.toString()
        }

        private fun bytes(text: String, from: Int): ByteArray {
            val out = ByteArray((text.length - from - 1) * BITS / 8 - (text[from].code - FIRST))
            var held = 0
            var bits = 0
            var n = 0
            for (i in from + 1 until text.length) {
                held = held shl BITS or (text[i].code - FIRST)
                bits += BITS
                while (bits >= 8 && n < out.size) {
                    bits -= 8
                    out[n++] = (held ushr bits).toByte()
                    held = held and ((1 shl bits) - 1)
                }
            }
            return out
        }

        private fun deflate(data: ByteArray): ByteArray {
            val d = Deflater(Deflater.BEST_SPEED, true)
            try {
                d.setInput(data)
                d.finish()
                return drain(data.size / 2) { if (d.finished()) 0 else d.deflate(it) }
            } finally {
                d.end()
            }
        }

        private fun inflate(data: ByteArray): ByteArray {
            val i = Inflater(true)
            try {
                // (one byte more than there is: that's how it wants data without a header)
                i.setInput(data + 0)
                return drain(data.size * 4) { if (i.finished()) 0 else i.inflate(it) }
            } finally {
                i.end()
            }
        }

        private inline fun drain(about: Int, read: (ByteArray) -> Int): ByteArray {
            val out = ByteArrayOutputStream(about + 16)
            val part = ByteArray(4096)
            while (true) {
                val n = read(part)
                if (n <= 0) return out.toByteArray()
                out.write(part, 0, n)
            }
        }
    }
}
