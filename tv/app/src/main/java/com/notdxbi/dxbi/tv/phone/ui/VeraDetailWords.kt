package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.Video

/** An episode's air date ("2025-07-11T00:00:00Z") as "11 Jul 2025": every episode of a season showed the same year */
fun airDate(released: String?): String? {
    val iso = released?.take(10) ?: return null
    // (SimpleDateFormat: java.time needs Android 8, and phones from Android 7 are supported)
    return runCatching {
        val date = java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).parse(iso)!!
        java.text.SimpleDateFormat("d MMM yyyy", java.util.Locale.getDefault()).format(date)
    }.getOrNull() ?: released.take(4)
}

/** The loaded title, keeping the name and logo its preview already showed */
internal fun veraKeepPreview(loaded: Title?, preview: Title?): Title? = when {
    loaded == null -> preview
    preview == null -> loaded
    else -> {
        val name = preview.name.ifBlank { loaded.name }
        val logo = preview.logo ?: loaded.logo
        val poster = preview.poster?.takeUnless { veraPosterPlaceholder.containsMatchIn(it) }
        loaded.copy(
            name = name,
            logo = logo,
            poster = poster ?: loaded.poster,
            background = preview.background ?: loaded.background,
            wide = if (poster != null) preview.wide else loaded.wide,
            year = loaded.year ?: preview.year,
            runtime = loaded.runtime ?: preview.runtime,
            imdb = loaded.imdb ?: preview.imdb,
            genres = loaded.genres.ifEmpty { preview.genres },
            description = loaded.description ?: preview.description,
        )
    }
}

internal fun seasonName(s: Int?) = when (s) {
    null -> "Episodes"
    0 -> "Specials"
    else -> "Season $s"
}

/** "S1 E2 · Title", leaving out whatever the addon didn't number */
internal fun episodeLabel(v: Video): String {
    val code = listOfNotNull(v.season?.let { "S$it" }, v.episode?.let { "E$it" }).joinToString(" ")
    return when {
        code.isEmpty() -> v.title
        v.title.isEmpty() -> code
        else -> "$code · ${v.title}"
    }
}

internal fun isWikipediaCriticsUrl(url: String?): Boolean {
    val parsed = url?.trim()?.let { okhttp3.HttpUrl.run { it.toHttpUrlOrNull() } } ?: return false
    return parsed.scheme == "https" &&
        parsed.host.equals("en.wikipedia.org", ignoreCase = true) &&
        parsed.port == 443 &&
        parsed.username.isEmpty() &&
        parsed.password.isEmpty()
}
