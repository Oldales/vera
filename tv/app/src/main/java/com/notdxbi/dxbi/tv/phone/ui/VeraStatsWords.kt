package com.notdxbi.dxbi.tv.phone.ui

internal fun statsPlural(n: Int, one: String, many: String = one + "s") = "$n ${if (n == 1) one else many}"

/** What a title is, from Stremio's type: anything that isn't a series used to read "Film" */
internal fun statsTypeName(type: String) = when (type) {
    "series" -> "Series"
    "movie" -> "Film"
    "tv", "channel" -> "TV"
    "anime" -> "Anime"
    else -> type.replaceFirstChar { it.uppercase() }.ifEmpty { "Title" }
}
