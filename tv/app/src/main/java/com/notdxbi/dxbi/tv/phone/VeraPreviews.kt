package com.notdxbi.dxbi.tv.phone

/** Titles handed from one screen to the next, so details can show the art while it loads */
internal val previews = mutableMapOf<String, Title>()

internal fun veraClearPreviews() { previews.clear() }
