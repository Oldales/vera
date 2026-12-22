package com.notdxbi.dxbi.tv.phone.net

import android.content.Context
import android.net.ConnectivityManager
import android.os.PowerManager
import android.os.SystemClock
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import com.notdxbi.dxbi.tv.MainActivity
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.phone.isCanonicalMovieId
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import java.io.ByteArrayInputStream

/** How much is fetched before it's asked for: all of it on Wi-Fi, little on mobile data, nothing in battery saver */
internal enum class VeraPreload {
    Full, Light, Off;

    companion object {
        fun of(metered: Boolean, saver: Boolean): VeraPreload = if (saver) Off else if (metered) Light else Full

        @Volatile private var readAt = 0L
        @Volatile private var last = Light

        /** Now's answer (read again every few seconds: every card asks) */
        fun now(context: Context): VeraPreload {
            val now = SystemClock.elapsedRealtime()
            if (readAt != 0L && now - readAt < 5_000L) return last
            val metered = runCatching {
                (context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager).isActiveNetworkMetered
            }.getOrDefault(true)
            val saver = runCatching { (context.getSystemService(Context.POWER_SERVICE) as PowerManager).isPowerSaveMode }.getOrDefault(false)
            last = of(metered, saver)
            readAt = now
            return last
        }
    }
}

/**
 * The phone's kept stream answers ([VeraStreamKeep]) and the searches made ahead: the first title of Continue
 * Watching once Home is up, and a title a finger rests on. A search ahead only reads the addons' lists, as opening
 * the title does: nothing is played, resolved or downloaded, and each addon's server gets only a few of them
 * ([VeraAheadBudget]).
 */
internal object VeraStreamsAhead {
    private val keep by lazy { VeraStreamKeep(VeraHttp.client) }
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO.limitedParallelism(8))
    @Volatile private var addons: List<AddonDescriptor> = emptyList()

    /** The page's own user agent, from its requests: an addon that asks who's calling hears the same name both ways */
    @Volatile private var agent: String? = null

    /** On the page's request thread: an addon's stream answer, or null to leave the request to the page */
    fun intercept(request: WebResourceRequest): WebResourceResponse? {
        val headers = request.requestHeaders.orEmpty()
        if (agent == null) headers.entries.firstOrNull { it.key.equals("User-Agent", true) }?.let { agent = it.value }
        if (!request.method.equals("GET", true) || request.isForMainFrame) return null
        val a = keep.answer(request.url.toString(), headers) ?: return null
        val kind = a.headers.entries.firstOrNull { it.key.equals("Content-Type", true) }?.value?.substringBefore(';')?.trim()
        return WebResourceResponse(kind ?: "application/json", "utf-8", a.code, a.reason, a.headers, ByteArrayInputStream(a.body))
    }

    /** The settled addons of the viewer on screen */
    fun setAddons(list: List<AddonDescriptor>) { addons = list }

    /** True once a search ahead has what it needs: the viewer's addons and the page's name */
    val ready: Boolean get() = agent != null && addons.isNotEmpty()

    /** Asks the addons for [videoId]'s streams (a film's own id when null) before its page is opened */
    fun search(context: Context, type: String, id: String, videoId: String?, light: Boolean) {
        val mode = VeraPreload.now(context)
        if (mode == VeraPreload.Off || (mode == VeraPreload.Light && !light)) return
        val video = videoId ?: id.takeIf { isCanonicalMovieId(type, id) } ?: return
        val name = agent ?: return
        val headers = mapOf("User-Agent" to name, "Accept" to "application/json", "Origin" to PAGE, "Referer" to "$PAGE/")
        for (url in streamUrls(addons, type, video)) if (keep.mayAhead(url)) scope.launch { keep.answer(url, headers, ahead = true) }
    }

    /** Try again on a title: its addons are asked anew */
    fun forget(id: String, videoId: String?) {
        keep.forget(id)
        if (videoId != null) keep.forget(videoId)
    }

    /** Another profile, account or key; a stream that no longer plays, or one another app plays (it doesn't say how that went) */
    fun clear() = keep.clear()

    fun onViewerSwitch() {
        addons = emptyList()
        keep.clear()
    }

    private val PAGE = MainActivity.STREMIO_ORIGIN
}

/** The addresses of [video]'s streams, one for every addon that has any for it */
internal fun streamUrls(addons: List<AddonDescriptor>, type: String, video: String): List<String> =
    addons.filter { addonServes(it, "stream", type, video) }
        .mapNotNull { buildResourceUrl(it.transportUrl, "stream", type, video) }
        .filter { VeraStreamKeep.streamAddress(it) != null }
        .distinct()
