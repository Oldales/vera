package com.notdxbi.dxbi.tv.playback

import kotlinx.cinterop.toKString

/** Where build.gradle.kts says the speech detector's numbers are */
@OptIn(kotlinx.cinterop.ExperimentalForeignApi::class)
internal fun standin.JSystem.getProperty(name: String): String? =
    if (name == "vera.speechFile") platform.posix.getenv("VERA_SPEECH")?.toKString() else null

internal fun speechWeights(): ByteArray = java.io.File(standin.JSystem.getProperty("vera.speechFile")!!).readBytes()
