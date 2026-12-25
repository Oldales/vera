package standin

import java.text.Normalizer

// What an iPhone does its own way (appleMain) and the computers that run the tests in theirs (otherMain)

/** The phone's first language, as "fr-CA" */
internal expect fun phoneLanguage(): String

internal expect fun normalized(text: String, form: Normalizer.Form): String

/** A date in the phone's time zone, by an ICU pattern and a language ("" for none) */
internal expect fun dateText(ms: Long, pattern: String, language: String): String
internal expect fun dateFrom(text: String, pattern: String, language: String): Long?

internal expect fun numberText(n: Long, language: String): String

/** Dates a file; false when it can't */
internal expect fun setModified(path: String, ms: Long): Boolean
