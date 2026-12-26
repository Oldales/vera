package standin

// FIPS 180-4: the first 32 bits of the fractional parts of the cube roots of the first 64 primes
private val K = intArrayOf(
    0x428a2f98, 0x71374491, -0x4a3f0431, -0x164a245b, 0x3956c25b, 0x59f111f1, -0x6dc07d5c, -0x54e3a12b,
    -0x27f85568, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, -0x7f214e02, -0x6423f959, -0x3e640e8c,
    -0x1b64963f, -0x1041b87a, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    -0x67c1aeae, -0x57ce3993, -0x4ffcd838, -0x40a68039, -0x391ff40d, -0x2a586eb9, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, -0x7e3d36d2, -0x6d8dd37b,
    -0x5d40175f, -0x57e599b5, -0x3db47490, -0x3893ae5d, -0x2e6d17e7, -0x2966f9dc, -0x0bf1ca7b, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, -0x7b3787ec, -0x7338fdf8, -0x6f410006, -0x5baf9315, -0x41065c09, -0x398e870e,
)

internal fun sha256(input: ByteArray): ByteArray {
    val h = intArrayOf(0x6a09e667, -0x4498517b, 0x3c6ef372, -0x5ab00ac6, 0x510e527f, -0x64fa9774, 0x1f83d9ab, 0x5be0cd19)
    // (a 1 bit, zeros, and the length in bits, up to a whole block)
    val padded = input.copyOf((input.size + 8) / 64 * 64 + 64)
    padded[input.size] = 0x80.toByte()
    val bits = input.size.toLong() * 8
    for (i in 0 until 8) padded[padded.size - 1 - i] = (bits ushr (8 * i)).toByte()
    val w = IntArray(64)
    for (block in padded.indices step 64) {
        for (i in 0 until 16) {
            val at = block + i * 4
            w[i] = (padded[at].toInt() and 0xFF shl 24) or (padded[at + 1].toInt() and 0xFF shl 16) or (padded[at + 2].toInt() and 0xFF shl 8) or (padded[at + 3].toInt() and 0xFF)
        }
        for (i in 16 until 64) {
            val a = w[i - 15]
            val b = w[i - 2]
            w[i] = w[i - 16] + (a.rotateRight(7) xor a.rotateRight(18) xor (a ushr 3)) + w[i - 7] + (b.rotateRight(17) xor b.rotateRight(19) xor (b ushr 10))
        }
        val v = h.copyOf()
        for (i in 0 until 64) {
            val e = v[4]
            val a = v[0]
            val t1 = v[7] + (e.rotateRight(6) xor e.rotateRight(11) xor e.rotateRight(25)) + ((e and v[5]) xor (e.inv() and v[6])) + K[i] + w[i]
            val t2 = (a.rotateRight(2) xor a.rotateRight(13) xor a.rotateRight(22)) + ((a and v[1]) xor (a and v[2]) xor (v[1] and v[2]))
            v.copyInto(v, 1, 0, 7)
            v[4] += t1
            v[0] = t1 + t2
        }
        for (i in 0 until 8) h[i] += v[i]
    }
    return ByteArray(32) { (h[it / 4] ushr (24 - it % 4 * 8)).toByte() }
}
