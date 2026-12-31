package com.notdxbi.dxbi.tv.phone.ui

import kotlinx.cinterop.toKString

/** Where build.gradle.kts says vera/test/search-set and vera/test/fixtures are (a simulator starts elsewhere, so a path from here won't do) */
@OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)
internal fun standin.JSystem.getProperty(name: String): String? = when (name) {
    "vera.searchSetDir" -> platform.posix.getenv("VERA_SEARCH_SET")
    "vera.fixturesDir" -> platform.posix.getenv("VERA_FIXTURES")
    else -> null
}?.toKString()
