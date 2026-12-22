package com.notdxbi.dxbi.tv.phone.ui.detail

import android.content.Context
import android.graphics.Bitmap
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import coil3.network.HttpException
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.home.VeraLogoPick
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withTimeoutOrNull

/**
 * The logo a title's page shows for [logo] (VeraTitleInk.kt decides on a dark one). The page holds it, not its hero:
 * the hero is built again on the way back up the page, and must come back with the logo it left with.
 */
@Stable
internal class VeraPageLogo(private val title: Title, val logo: String?, known: VeraLogoChoice?) {
    private var ink by mutableStateOf(known)

    /** The dark logo's picture while it is being decided on */
    var dark by mutableStateOf<Bitmap?>(null)
        private set
    private var loaded by mutableStateOf<String?>(null)

    /** The picture to show; null for the title in words */
    val url: String? get() = if (ink?.look == VeraLogoLook.Written) null else ink?.url ?: logo
    val painted: Boolean get() = ink?.look == VeraLogoLook.Painted

    /** Loaded and settled; until then the title stands in words */
    val ready: Boolean get() = url != null && loaded == url && (ink != null || dark == null)

    fun onLoaded(url: String, bitmap: Bitmap?) {
        if (ink == null) dark = bitmap?.takeIf(VeraLogoPick::hasDarkInk)
        loaded = url
    }

    /** False when it's the addon's own logo that didn't load */
    fun onFailed(context: Context, error: Throwable): Boolean {
        val choice = ink?.takeIf { it.url != null } ?: return false
        val instead = choice.withoutWhite()
        // (offline it may well load next time)
        if (logo != null && error is HttpException && error.response.code in GONE) VeraTitleInk.gone(context, title, logo, instead)
        ink = instead
        return true
    }

    suspend fun decide(context: Context) {
        val bitmap = dark ?: return
        if (logo == null || ink != null) return
        coroutineScope {
            val choosing = async { VeraTitleInk.choose(context, title, logo, bitmap) }
            ink = withTimeoutOrNull(VeraTitleInk.WAIT_MS) { choosing.await() } ?: VeraTitleInk.own(bitmap)
            // (one found later is kept for the next visit: a logo on screen doesn't change)
        }
        dark = null
    }

    private companion object {
        val GONE = setOf(404, 410)
    }
}

@Composable
internal fun rememberVeraPageLogo(title: Title, logo: String?): VeraPageLogo {
    val context = LocalContext.current
    val shown = remember(title.type, title.id, logo) {
        VeraPageLogo(title, logo, logo?.let { VeraTitleInk.known(context, title, it) })
    }
    LaunchedEffect(shown, shown.dark) { shown.decide(context) }
    return shown
}
