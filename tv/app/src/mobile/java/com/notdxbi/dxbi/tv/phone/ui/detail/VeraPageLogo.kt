package com.notdxbi.dxbi.tv.phone.ui.detail

import android.content.Context
import android.graphics.Bitmap
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import coil3.network.HttpException
import com.notdxbi.dxbi.tv.phone.Title
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withTimeoutOrNull

/** Who decides on a page's dark logo: [VeraTitleInk] */
internal interface VeraLogoDesk {
    /** How long the page waits for [choose] before [own] decides */
    val waitMs: Long
    fun isDark(bitmap: Bitmap): Boolean
    suspend fun own(bitmap: Bitmap): VeraLogoChoice
    suspend fun choose(context: Context, t: Title, logo: String, bitmap: Bitmap): VeraLogoChoice
    fun gone(context: Context, t: Title, logo: String, instead: VeraLogoChoice)
}

/**
 * The logo a title's page shows for [logo] (VeraTitleInk.kt decides on a dark one). The page holds it, not its hero:
 * the hero is built again on the way back up the page, and must come back with the logo it left with.
 */
@Stable
internal class VeraPageLogo(
    private val title: Title,
    val logo: String?,
    known: VeraLogoChoice?,
    private val desk: VeraLogoDesk = VeraTitleInk,
) {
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
        if (ink == null) dark = bitmap?.takeIf(desk::isDark)
        loaded = url
    }

    /** False when it's the addon's own logo that didn't load */
    fun onFailed(context: Context, error: Throwable): Boolean {
        val choice = ink?.takeIf { it.url != null } ?: return false
        val instead = choice.withoutWhite()
        // (offline it may well load next time)
        if (logo != null && error is HttpException && error.response.code in GONE) desk.gone(context, title, logo, instead)
        ink = instead
        return true
    }

    suspend fun decide(context: Context) {
        val bitmap = dark ?: return
        if (logo == null || ink != null) return
        coroutineScope {
            val choosing = async { desk.choose(context, title, logo, bitmap) }
            ink = withTimeoutOrNull(desk.waitMs) { choosing.await() } ?: desk.own(bitmap)
            // (one found later is kept for the next visit: a logo on screen doesn't change)
        }
        dark = null
    }

    private companion object {
        val GONE = setOf(404, 410)
    }
}

/**
 * What one visit to a title's page settled about its logo. The screen holds it: turned on its side it builds the
 * page anew, and that one too must show the logo already on screen.
 */
@Stable
internal class VeraPageLogos {
    /** The addons' logos that didn't load */
    var failed by mutableStateOf(emptySet<String>())
    private var shown: VeraPageLogo? = null

    /** The logo on screen for as long as it loads, else the first of [offered] */
    fun next(offered: List<String?>): String? = (listOf(shown?.logo) + offered).firstOrNull { it != null && it !in failed }

    /** The page's logo for [logo]: the one on screen when that's it */
    fun page(logo: String?, make: () -> VeraPageLogo): VeraPageLogo = shown?.takeIf { it.logo == logo } ?: make()

    fun show(page: VeraPageLogo) {
        shown = page
    }
}

@Composable
internal fun rememberVeraPageLogo(logos: VeraPageLogos, title: Title, offered: List<String?>): VeraPageLogo {
    val context = LocalContext.current
    val logo = logos.next(offered)
    val page = remember(logos, logo) {
        logos.page(logo) { VeraPageLogo(title, logo, logo?.let { VeraTitleInk.known(context, title, it) }) }
    }
    SideEffect { logos.show(page) }
    LaunchedEffect(page, page.dark) { page.decide(context) }
    return page
}
