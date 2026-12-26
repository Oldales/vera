package com.notdxbi.dxbi.tv.phone.ui

import kotlinx.cinterop.toKString

/** Where build.gradle.kts says vera/test/search-set is (for VeraSearchRankingTest) */
@OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)
internal fun standin.JSystem.getProperty(name: String): String? =
    if (name == "vera.searchSetDir") platform.posix.getenv("VERA_SEARCH_SET")?.toKString() else null
