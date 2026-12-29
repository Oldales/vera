package com.notdxbi.dxbi.tv.diagnostics

/**
 * What Android writes down when a crash is below the app's own code (`debuggerd/proto/tombstone.proto`): the signal, the thread it was on
 * and what that thread was doing. The rest of the file stays out: memory, open files and the log can have a link in them.
 */
internal object VeraTombstone {
    /** One field of a message: a number, or the bytes [from] until [to] */
    private class Field(val id: Int, val number: Long, val from: Int, val to: Int)

    private class Frame(val at: Long, val function: String, val offset: Long, val file: String, val build: String)
    private class Lane(val id: Long, val name: String, val frames: List<Frame>) {
        val inOurs = frames.any { LIBRARIES.containsMatchIn(it.file) }
    }

    /** Null when [trace] isn't such a file, or was cut off */
    fun read(trace: ByteArray): String? = try {
        val fields = fields(trace, 0, trace.size)
        val crashed = fields.firstOrNull { it.id == TID }?.number
        val lanes = fields.filter { it.id == THREADS }.mapNotNull { entry -> fields(trace, entry.from, entry.to).firstOrNull { it.id == 2 }?.let { lane(trace, it) } }
        if (crashed == null || lanes.isEmpty()) null else told(trace, fields, crashed, lanes)
    } catch (e: IndexOutOfBoundsException) {
        null
    }

    private fun told(trace: ByteArray, fields: List<Field>, crashed: Long, lanes: List<Lane>) = buildString {
        fields.firstOrNull { it.id == SIGNAL }?.let { append(signal(trace, it)).append('\n') }
        fields.firstOrNull { it.id == ABORT }?.let { said(trace, it) }?.let { append("abort: ").append(it).append('\n') }
        for (cause in fields.filter { it.id == CAUSE }) {
            fields(trace, cause.from, cause.to).firstOrNull { it.id == 1 }?.let { said(trace, it) }?.let { append("cause: ").append(it).append('\n') }
        }
        val it = lanes.firstOrNull { l -> l.id == crashed }
        if (it == null) append("thread ").append(crashed).append(" isn't in it\n") else show(it, "CRASHED ", 40)
        // (what the player, the sound and the signs were doing at that moment)
        lanes.filter { l -> l.id != crashed && (l.inOurs || OURS.containsMatchIn(l.name)) }.sortedByDescending(Lane::inOurs).take(14).forEach { l -> show(l, "", 7) }
    }

    private fun StringBuilder.show(lane: Lane, mark: String, most: Int) {
        append(mark).append("thread ").append(lane.name).append('\n')
        for (f in lane.frames.take(most)) {
            append("  ").append(f.file).append(" 0x").append(java.lang.Long.toHexString(f.at))
            if (f.function.isNotEmpty()) append(' ').append(f.function).append('+').append(f.offset)
            if (f.build.isNotEmpty() && LIBRARIES.containsMatchIn(f.file)) append(" (").append(f.build.take(8)).append(')')
            append('\n')
        }
    }

    private fun signal(b: ByteArray, at: Field): String {
        val f = fields(b, at.from, at.to)
        val words = listOf(2, 4).mapNotNull { id -> f.firstOrNull { it.id == id }?.let { text(b, it) } }.joinToString(" ")
        val hasAddress = f.any { it.id == 8 && it.number != 0L }
        return if (hasAddress) "$words at 0x" + java.lang.Long.toHexString(f.firstOrNull { it.id == 9 }?.number ?: 0) else words
    }

    private fun lane(b: ByteArray, at: Field): Lane {
        val f = fields(b, at.from, at.to)
        return Lane(f.firstOrNull { it.id == 1 }?.number ?: 0, f.firstOrNull { it.id == 2 }?.let { text(b, it) }.orEmpty(), f.filter { it.id == 4 }.map { frame(b, it) })
    }

    private fun frame(b: ByteArray, at: Field): Frame {
        val f = fields(b, at.from, at.to)
        fun word(id: Int) = f.firstOrNull { it.id == id }?.let { text(b, it) }.orEmpty()
        fun number(id: Int) = f.firstOrNull { it.id == id }?.number ?: 0
        return Frame(number(1), word(4).take(120), number(5), word(6).substringAfterLast('/'), word(8))
    }

    private fun text(b: ByteArray, f: Field) = String(b, f.from, f.to - f.from, Charsets.UTF_8)

    /** Words a library wrote: never with a link in them */
    private fun said(b: ByteArray, f: Field) = text(b, f).takeIf { "://" !in it && it.isNotBlank() }?.take(300)

    private fun fields(b: ByteArray, from: Int, to: Int): List<Field> {
        val out = ArrayList<Field>()
        var at = from
        fun number(): Long {
            var n = 0L
            var shift = 0
            while (true) {
                if (at >= to || shift > 63) throw IndexOutOfBoundsException()
                val c = b[at++].toInt()
                n = n or ((c and 127).toLong() shl shift)
                if (c >= 0) return n
                shift += 7
            }
        }
        while (at < to) {
            val key = number()
            val id = (key ushr 3).toInt()
            when ((key and 7).toInt()) {
                0 -> out += Field(id, number(), 0, 0)
                1 -> at += 8
                2 -> {
                    val size = number()
                    if (size < 0 || size > to - at) throw IndexOutOfBoundsException()
                    out += Field(id, 0, at, at + size.toInt())
                    at += size.toInt()
                }
                5 -> at += 4
                else -> throw IndexOutOfBoundsException()
            }
        }
        return out
    }

    private const val TID = 6
    private const val SIGNAL = 10
    private const val ABORT = 14
    private const val CAUSE = 15
    private const val THREADS = 16
    private val LIBRARIES = Regex("lib(ffmpegJNI|veraffmpeg|ass|asskt)\\.so")
    private val OURS = Regex("^(ExoPlayer|[Vv]era|AudioTrack|AudioPort|MediaCodec)")
}
