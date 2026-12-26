package com.notdxbi.dxbi.tv.phone.net

import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import java.io.File
import java.net.TestWire
import kotlinx.cinterop.toKString
import okhttp3.HttpUrl
import okhttp3.OkHttpClient

// What Android's network tests in this package use without an import, or of OkHttp
internal typealias Thread = java.lang.Thread
internal annotation class JvmField
internal fun String(bytes: ByteArray, from: Int, count: Int, @Suppress("UNUSED_PARAMETER") charset: standin.JCharset) = bytes.decodeToString(from, from + count)
internal val java.util.Locale.Companion.FRANCE get() = forLanguageTag("fr-FR")
internal fun java.util.Locale.Companion.setDefault(locale: java.util.Locale) { chosen = locale }

/** A client that asks [route]'s address in place of some */
internal fun clientRouting(route: (HttpUrl, VeraHttp.VeraCachePolicy?) -> HttpUrl) = OkHttpClient(TestWire(route), keeps = true)

/** (the iPhone never had such a build) */
internal fun storedByOldBuild(@Suppress("UNUSED_PARAMETER") dir: File, @Suppress("UNUSED_PARAMETER") url: String) = false

internal fun VeraHttp.headOrRangeCheck(url: String, timeoutMs: Int = 10_000, maxRedirects: Int = 5) =
    headOrRangeProbe(url, timeoutMs, maxRedirects = maxRedirects) == true

internal fun File.listFiles(take: (File) -> Boolean) = listFiles()?.filter(take)?.toTypedArray()

/** Where build.gradle.kts says the fixtures are */
@OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)
internal fun standin.JSystem.getProperty(name: String): String? =
    if (name == "vera.fixturesDir") platform.posix.getenv("VERA_FIXTURES")?.toKString() else null
