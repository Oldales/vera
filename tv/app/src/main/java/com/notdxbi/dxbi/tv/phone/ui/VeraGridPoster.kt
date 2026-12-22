package com.notdxbi.dxbi.tv.phone.ui

private val largeTmdbImage = Regex("^https://image\\.tmdb\\.org/t/p/(?:original|w500|w780|w1280)/([a-zA-Z0-9_.-]+)$")

private val largeMetahubPoster = Regex("^https://images\\.metahub\\.space/poster/(?:large|original)/(.+)$")

/** Request smaller bytes for grid art when the source has a standard TMDB or Metahub size variant. */
internal fun veraGridPoster(url: String?): String? =
    url?.let {
        when {
            it.startsWith("https://image.tmdb.org/t/p/") -> largeTmdbImage.replace(it, "https://image.tmdb.org/t/p/w342/$1")
            it.startsWith("https://images.metahub.space/poster/") -> largeMetahubPoster.replace(it, "https://images.metahub.space/poster/medium/$1")
            else -> it
        }
    }
