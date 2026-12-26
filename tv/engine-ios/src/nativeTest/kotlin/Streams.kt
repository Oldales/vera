package java.io

/** Java's streams, as far as the local servers in Android's tests read and write */
abstract class InputStream {
    /** The next byte, or -1 at the end */
    abstract fun read(): Int

    fun read(into: ByteArray, at: Int, count: Int): Int {
        for (i in 0 until count) {
            val b = read()
            if (b < 0) return if (i == 0) -1 else i
            into[at + i] = b.toByte()
        }
        return count
    }

    fun bufferedReader() = BufferedReader(InputStreamReader(this))
}

class BufferedInputStream(private val from: InputStream) : InputStream() { override fun read() = from.read() }

class InputStreamReader(val from: InputStream, @Suppress("UNUSED_PARAMETER") charset: Any? = null)

class BufferedReader(private val reader: InputStreamReader) {
    fun readLine(): String? {
        val out = ByteArrayOutputStream()
        while (true) {
            val b = reader.from.read()
            if (b < 0) return if (out.size() == 0) null else out.toString("UTF-8")
            if (b == '\n'.code) return out.toString("UTF-8").removeSuffix("\r")
            out.write(b)
        }
    }
}

abstract class OutputStream {
    abstract fun write(bytes: ByteArray)
    fun flush() {}
}

class ByteArrayOutputStream {
    private var held = ByteArray(64)
    private var count = 0
    fun size() = count
    fun write(b: Int) { room(1); held[count++] = b.toByte() }
    fun write(bytes: ByteArray) { room(bytes.size); bytes.copyInto(held, count); count += bytes.size }
    fun toByteArray() = held.copyOf(count)
    fun toString(@Suppress("UNUSED_PARAMETER") charset: String) = held.decodeToString(0, count)
    private fun room(more: Int) { if (count + more > held.size) held = held.copyOf(maxOf(held.size * 2, count + more)) }
}
