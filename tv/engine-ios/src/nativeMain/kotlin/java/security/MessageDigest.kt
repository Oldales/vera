package java.security

/** SHA-256, the only one asked for (names of saved answers) */
class MessageDigest private constructor() {
    fun reset() {}
    fun digest(input: ByteArray): ByteArray = standin.sha256(input)

    companion object {
        fun getInstance(name: String): MessageDigest {
            require(name == "SHA-256") { "$name isn't built for the iPhone" }
            return MessageDigest()
        }
    }
}
