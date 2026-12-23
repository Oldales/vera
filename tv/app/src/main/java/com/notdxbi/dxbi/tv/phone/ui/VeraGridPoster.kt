package com.notdxbi.dxbi.tv.phone.ui

private val largeTmdbImage = Regex("^https://image\\.tmdb\\.org/t/p/(?:original|w500|w780|w1280)/([a-zA-Z0-9_.-]+)$")

private val largeMetahubPoster = Regex("^https://images\\.metahub\\.space/poster/(?:large|original)/(.+)$")

/**
 * TMDB's poster size for a card [cardPx] wide: 342 pixels, or 500 on a screen whose cards have more pixels than that
 * to fill (a 1440-pixel-wide phone's are about 414), where the smaller one looked soft.
 */
internal fun veraTmdbPosterSize(cardPx: Float): String = if (cardPx > 342f * 1.1f) "w500" else "w342"

private val gridPosterSize: String by lazy {
    val r = android.content.res.Resources.getSystem()
    val narrow = minOf(r.configuration.screenWidthDp, r.configuration.screenHeightDp)
    veraTmdbPosterSize(com.notdxbi.dxbi.tv.phone.ui.shared.veraPosterWidthDp(narrow) * r.displayMetrics.density)
}

/** Request smaller bytes for grid art when the source has a standard TMDB or Metahub size variant. [size]: TMDB's, else for a phone's grid. */
internal fun veraGridPoster(url: String?, size: String? = null): String? =
    url?.let {
        when {
            it.startsWith("https://image.tmdb.org/t/p/") -> largeTmdbImage.replace(it, "https://image.tmdb.org/t/p/${size ?: gridPosterSize}/$1")
            it.startsWith("https://images.metahub.space/poster/") -> largeMetahubPoster.replace(it, "https://images.metahub.space/poster/medium/$1")
            else -> it
        }
    }

/** An addon's own "no poster" picture (AIOMetadata's missing_poster.png…): loads fine, but isn't a poster */
internal val veraPosterPlaceholder =
    Regex("missing|placeholder|no[-_]?(poster|image|img|art)|default[-_]?poster", RegexOption.IGNORE_CASE)
