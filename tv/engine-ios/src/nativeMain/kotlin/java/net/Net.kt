package java.net

class SocketTimeoutException(message: String? = null) : java.io.InterruptedIOException(message)

/** A form's encoding: "+" is a space, and a broken "%" is an error */
object URLDecoder {
    fun decode(s: String, @Suppress("UNUSED_PARAMETER") charset: String): String = standin.percentDecode(s, plusIsSpace = true, strict = true)
}

object URLEncoder {
    fun encode(s: String, @Suppress("UNUSED_PARAMETER") charset: String): String = buildString {
        for (b in s.encodeToByteArray()) {
            val c = b.toInt() and 0xFF
            when (val letter = c.toChar()) {
                in 'a'..'z', in 'A'..'Z', in '0'..'9', '.', '-', '*', '_' -> append(letter)
                ' ' -> append('+')
                else -> append('%').append(c.toString(16).uppercase().padStart(2, '0'))
            }
        }
    }
}
