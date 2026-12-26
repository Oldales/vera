package java.text

import java.util.Date
import java.util.Locale

object Normalizer {
    enum class Form { NFD, NFKD, NFKC }
    fun normalize(s: CharSequence, form: Form): String {
        val text = s.toString()
        return if (text.all { it.code < 0x80 }) text else standin.normalized(text, form)
    }
}

class SimpleDateFormat(private val pattern: String, private val locale: Locale) {
    fun format(d: Date): String = standin.dateText(d.time, pattern, locale.toLanguageTag())
    fun parse(s: String): Date? = Date(standin.dateFrom(s, pattern, locale.toLanguageTag()) ?: throw ParseException(s))
}

class ParseException(s: String) : Exception("Unparseable date: \"$s\"")

/** Whole numbers, grouped as in the phone's language */
class NumberFormat private constructor(private val locale: Locale) {
    fun format(n: Long): String = standin.numberText(n, locale.toLanguageTag())
    fun format(n: Int): String = format(n.toLong())

    companion object {
        fun getIntegerInstance(locale: Locale = Locale.getDefault()) = NumberFormat(locale)
    }
}
