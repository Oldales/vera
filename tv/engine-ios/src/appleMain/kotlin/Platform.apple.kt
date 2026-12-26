package standin

import java.text.Normalizer
import platform.Foundation.NSCalendar
import platform.Foundation.NSCalendarIdentifierGregorian
import platform.Foundation.NSDate
import platform.Foundation.NSDateFormatter
import platform.Foundation.NSLocale
import platform.Foundation.NSNumber
import platform.Foundation.NSNumberFormatter
import platform.Foundation.NSNumberFormatterDecimalStyle
import platform.Foundation.NSString
import platform.Foundation.create
import platform.Foundation.dateWithTimeIntervalSince1970
import platform.Foundation.decomposedStringWithCanonicalMapping
import platform.Foundation.decomposedStringWithCompatibilityMapping
import platform.Foundation.precomposedStringWithCompatibilityMapping
import platform.Foundation.preferredLanguages
import platform.Foundation.timeIntervalSince1970
import platform.Foundation.NSFileManager
import platform.Foundation.NSFileModificationDate

// (NSLocale.currentLocale would say English on a French iPhone: the app itself is only in English)
internal actual fun phoneLanguage(): String = NSLocale.preferredLanguages.firstOrNull() as? String ?: "en-US"

@Suppress("CAST_NEVER_SUCCEEDS")
internal actual fun normalized(text: String, form: Normalizer.Form): String = (text as NSString).let {
    when (form) {
        Normalizer.Form.NFD -> it.decomposedStringWithCanonicalMapping
        Normalizer.Form.NFKD -> it.decomposedStringWithCompatibilityMapping
        Normalizer.Form.NFKC -> it.precomposedStringWithCompatibilityMapping
    }
}

// (en_US_POSIX is what never changes with the iPhone's settings, as Java's ROOT and US don't)
private fun localeOf(language: String) = NSLocale(localeIdentifier = if (language.isEmpty() || language == "en-US") "en_US_POSIX" else language)

/** Making one takes longer than using it. Safe to use from many threads, once set */
private val formatters = java.util.concurrent.ConcurrentHashMap<String, NSDateFormatter>()
private fun formatter(pattern: String, language: String) = formatters.computeIfAbsent("$language|$pattern") {
    NSDateFormatter().apply {
        calendar = NSCalendar(calendarIdentifier = NSCalendarIdentifierGregorian)
        locale = localeOf(language)
        dateFormat = pattern
    }
}

internal actual fun dateText(ms: Long, pattern: String, language: String): String =
    formatter(pattern, language).stringFromDate(NSDate.dateWithTimeIntervalSince1970(ms / 1000.0))

internal actual fun dateFrom(text: String, pattern: String, language: String): Long? =
    formatter(pattern, language).dateFromString(text)?.let { (it.timeIntervalSince1970 * 1000).toLong() }

private val numbers = java.util.concurrent.ConcurrentHashMap<String, NSNumberFormatter>()

internal actual fun numberText(n: Long, language: String): String =
    numbers.computeIfAbsent(language) {
        NSNumberFormatter().apply {
            numberStyle = NSNumberFormatterDecimalStyle
            locale = NSLocale(localeIdentifier = language.ifEmpty { "en_US_POSIX" })
        }
    }.stringFromNumber(NSNumber(longLong = n)) ?: n.toString()

internal actual fun setModified(path: String, ms: Long): Boolean =
    NSFileManager.defaultManager.setAttributes(mapOf<Any?, Any?>(NSFileModificationDate to NSDate.dateWithTimeIntervalSince1970(ms / 1000.0)), ofItemAtPath = path, error = null)
