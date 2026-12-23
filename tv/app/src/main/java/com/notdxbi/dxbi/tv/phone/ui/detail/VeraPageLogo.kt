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
import kotlinx.coroutines.withTimeoutOrNull

/** Who decides on a page's dark logo: [VeraTitleInk] */
internal interface VeraLogoDesk {
    /** How long the page waits for [choose] before the logo itself decides */
    val waitMs: Long

    /** [bitmap] measured; null when it can't be, or holds nothing */
    suspend fun ink(bitmap: Bitmap): VeraLogoInk?

    /** Decides for a dark [logo] that would itself be shown as [own] */
    suspend fun choose(context: Context, t: Title, logo: String, own: VeraLogoLook): VeraLogoChoice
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

    /** The logo reads as it is. Settled once: a page turned on its side loads it at another size */
    private var readable by mutableStateOf(false)

    /** The logo's picture while it is being decided on */
    var undecided by mutableStateOf<Bitmap?>(null)
        private set
    private var loaded by mutableStateOf<String?>(null)

    /** The picture to show; null for the title in words */
    val url: String? get() = if (ink?.look == VeraLogoLook.Written) null else ink?.url ?: logo
    val painted: Boolean get() = ink?.look == VeraLogoLook.Painted

    /** Loaded and settled; until then the title stands in words */
    val ready: Boolean get() = url != null && loaded == url && (ink != null || readable)

    /** [logo] is the page's: it shows, or it was seen and the title reads better in words */
    val settled: Boolean get() = logo != null && (ready || url == null)

    /**
     * The title stands in words: at once when there is surely no logo ([settled]: the page knows all it will), else
     * only while the logo takes long ([late]), and then until it's [drawn]
     */
    fun inWords(drawn: Boolean, late: Boolean, settled: Boolean): Boolean =
        !(ready && drawn) && (late || url == null && (logo != null || settled))

    fun onLoaded(url: String, bitmap: Bitmap?) {
        if (ink == null && !readable) if (bitmap == null) readable = true else undecided = bitmap
        loaded = url
    }

    /** False when it's the addon's own logo that didn't load */
    fun onFailed(context: Context, error: Throwable): Boolean {
        val choice = ink?.takeIf { it.url != null } ?: return false
        val instead = choice.withoutWhite()
        // (offline it may well load next time)
        if (logo != null && gone(error)) desk.gone(context, title, logo, instead)
        ink = instead
        return true
    }

    suspend fun decide(context: Context) {
        val bitmap = undecided ?: return
        if (logo == null || ink != null || readable) return
        val drawn = desk.ink(bitmap)
        if (drawn?.dark == true) {
            // (one found later is kept for the next visit: a logo on screen doesn't change)
            ink = withTimeoutOrNull(desk.waitMs) { desk.choose(context, title, logo, drawn.own) } ?: VeraLogoChoice(drawn.own)
        } else readable = true
        undecided = null
    }

    companion object {
        private val GONE = setOf(404, 410)

        /** The picture is no longer there, rather than not reached just now */
        fun gone(error: Throwable): Boolean = error is HttpException && error.response.code in GONE
    }
}

/**
 * What one visit to a title's page settled about its logo. The screen holds it: turned on its side it builds the
 * page anew, and that one too must show the logo already on screen.
 */
@Stable
internal class VeraPageLogos(
    /** The logo the tapped card brought */
    private val card: String? = null,
) {
    /** The addons' logos that didn't load */
    var failed by mutableStateOf(emptySet<String>())
    private val passing = HashSet<String>()

    /** [url] didn't load; offline or a busy server is no reason to give the title another logo for good */
    fun fail(url: String, error: Throwable) {
        if (VeraPageLogo.gone(error)) passing -= url else passing += url
        failed += url
    }

    /** What this page settles on is the title's logo from now on: not one standing in for a logo that may load again */
    val lasting: Boolean get() = failed.none { it in passing }
    private var shown: VeraPageLogo? = null

    /**
     * The logos to try, best first: the card's, the one of [about] (which has the textless poster too), then the
     * details' own ([loaded]), which waits until About has [answered]. Whichever came first used to win, so a title
     * could change its logo from one visit to the next (`offer` in TitleLogoSpec.lean). The one it settled on last time
     * goes before them all ([rememberVeraPageLogo]): one card brings a logo and the next doesn't.
     */
    fun offer(about: String?, answered: Boolean, loaded: String?): List<String?> =
        listOf(card, about, loaded.takeIf { answered })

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
    val last = remember(logos) { VeraTitleInk.last(context, title) }
    val logo = logos.next(listOf(last) + offered)
    val page = remember(logos, logo) {
        logos.page(logo) { VeraPageLogo(title, logo, logo?.let { VeraTitleInk.known(context, title, it) }) }
    }
    SideEffect { logos.show(page) }
    LaunchedEffect(page, page.undecided) { page.decide(context) }
    LaunchedEffect(page, page.settled) { if (page.settled && logo != null && logos.lasting) VeraTitleInk.settled(context, title, logo) }
    return page
}
