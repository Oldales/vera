package com.notdxbi.dxbi.tv.phone.ui

import android.content.res.Resources
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPosterWidthDp

/** TMDB's poster size for this phone's grid ([veraTmdbPosterSize]) */
internal val gridPosterSize: String by lazy {
    val r = Resources.getSystem()
    val narrow = minOf(r.configuration.screenWidthDp, r.configuration.screenHeightDp)
    veraTmdbPosterSize(veraPosterWidthDp(narrow) * r.displayMetrics.density)
}
