package standin

import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.pow
import kotlin.native.concurrent.ThreadLocal
import kotlin.time.Clock
import kotlin.time.ExperimentalTime
import kotlin.time.TimeSource

@OptIn(ExperimentalTime::class)
internal fun nowMs(): Long = Clock.System.now().toEpochMilliseconds()
private val start = TimeSource.Monotonic.markNow()

internal object JSystem {
    fun currentTimeMillis() = nowMs()
    fun nanoTime(): Long = start.elapsedNow().inWholeNanoseconds
    fun arraycopy(a: FloatArray, i: Int, b: FloatArray, j: Int, n: Int) { a.copyInto(b, j, i, i + n) }
    fun arraycopy(a: IntArray, i: Int, b: IntArray, j: Int, n: Int) { a.copyInto(b, j, i, i + n) }
    fun arraycopy(a: ByteArray, i: Int, b: ByteArray, j: Int, n: Int) { a.copyInto(b, j, i, i + n) }
}

internal object JMath {
    fun round(d: Double): Long = floor(d + 0.5).toLong()
    fun round(d: Float): Int = floor(d + 0.5f).toInt()
    fun pow(a: Double, b: Double) = a.pow(b)
    fun floorMod(a: Int, b: Int) = a.mod(b)
    fun floorMod(a: Long, b: Long) = a.mod(b)
    fun floorDiv(a: Long, b: Long) = a.floorDiv(b)
    fun floorDiv(a: Int, b: Int) = a.floorDiv(b)
    fun abs(a: Int) = kotlin.math.abs(a)
    fun max(a: Int, b: Int) = maxOf(a, b)
    fun min(a: Int, b: Int) = minOf(a, b)
}

class JCharset internal constructor()
internal object JCharsets { val UTF_8 = JCharset() }

internal object JCharacter {
    fun toChars(n: Int): CharArray = codePoint(n).toCharArray()
}

internal fun codePoint(n: Int): String =
    if (n < 0x10000) n.toChar().toString()
    else charArrayOf((0xD800 + ((n - 0x10000) shr 10)).toChar(), (0xDC00 + ((n - 0x10000) and 0x3FF)).toChar()).concatToString()

/** java.lang.ThreadLocal: a value of its own on every thread */
class PerThread<T> private constructor(private val make: () -> T) {
    @Suppress("UNCHECKED_CAST")
    fun get(): T = perThread.getOrPut(this) { make() } as T

    companion object { fun <T> withInitial(f: () -> T) = PerThread(f) }
}

@ThreadLocal
private val perThread = HashMap<Any, Any?>()

/** String.format with what the shared files use: %s, %d, %0Nd, %.Nf, %x and %%, always with a point and no grouping */
internal fun formatText(f: String, args: Array<out Any?>): String {
    var n = 0
    return FORMAT.replace(f) { m ->
        val (zero, width, digits, kind) = m.destructured
        if (kind == "%") return@replace "%"
        val a = args[n++]
        val t = when (kind) {
            "f" -> fixed((a as Number).toDouble(), digits.toIntOrNull() ?: 6)
            "x" -> ((a as Number).toLong() and (if (a is Byte) 0xFFL else if (a is Int) 0xFFFFFFFFL else -1L)).toULong().toString(16)
            "s", "d" -> a.toString()
            else -> throw IllegalArgumentException("%$kind isn't built for the iPhone (engine-ios, Core.kt)")
        }
        val w = width.toIntOrNull() ?: 0
        if (zero.isNotEmpty() && t.startsWith("-")) "-" + t.drop(1).padStart(w - 1, '0') else t.padStart(w, if (zero.isEmpty()) ' ' else '0')
    }
}

private val FORMAT = Regex("%(0?)(\\d*)(?:\\.(\\d+))?([a-zA-Z%])")

/** Half up on the number's shortest decimal digits, as java.util.Formatter does */
private fun fixed(d: Double, digits: Int): String {
    if (d.isNaN()) return "NaN"
    if (d.isInfinite()) return if (d > 0) "Infinity" else "-Infinity"
    val shown = abs(d).toString().lowercase()
    val mantissa = shown.substringBefore('e')
    val whole = mantissa.substringBefore('.')
    // (all the digits, and where the point is in them)
    var all = whole + mantissa.substringAfter('.', "")
    var point = whole.length + shown.substringAfter('e', "0").toInt()
    if (point < 0) { all = "0".repeat(-point) + all; point = 0 }
    val end = point + digits
    all = all.padEnd(end + 1, '0')
    val kept = ("0" + all.substring(0, end)).toCharArray()
    if (all[end] >= '5') {
        var i = kept.lastIndex
        while (kept[i] == '9') kept[i--] = '0'
        kept[i] = kept[i] + 1
    }
    val text = kept.concatToString()
    val before = text.dropLast(digits).trimStart('0').ifEmpty { "0" }
    return (if (d < 0 || 1 / d < 0) "-" else "") + before + (if (digits == 0) "" else "." + text.takeLast(digits))
}
