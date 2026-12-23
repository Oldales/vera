package com.notdxbi.dxbi.tv.phone.ui.home

import android.content.Context
import coil3.SingletonImageLoader
import coil3.request.ImageRequest
import coil3.size.Precision
import coil3.size.Scale
import com.notdxbi.dxbi.tv.phone.Load
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPosterColumns
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPosterWidthDp
import com.notdxbi.dxbi.tv.phone.ui.veraGridPoster
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

/**
 * The posters Home opens with, read from the phone's disk and decoded at the cards' own size while the launch intro
 * and the profile picker are up, so Home draws them on its first frame instead of filling in.
 */
internal object VeraHomeWarm {
    private const val ROWS = 3

    /** Continue Watching's first cards, then the first rows', [across] from each */
    fun pictures(resume: List<Title>, rows: List<VeraHomeEntry>, across: Int): List<String> =
        (listOf(resume) + rows.map { it.titles }.filter { it.isNotEmpty() }.take(ROWS))
            .flatMap { row -> row.take(across).mapNotNull { veraGridPoster(it.art) } }
            .distinct()

    suspend fun warm(context: Context, stremio: Stremio) {
        // (the rows saved last time, read off the main thread as the app starts)
        val who = stremio.veraSavedHome.await() ?: return
        val widthDp = context.resources.configuration.screenWidthDp
        val catalogs = stremio.rows.value.filter { it.state == Load.Ready && it.items.isNotEmpty() }
        val rows = veraHomeRows(who, stremio.forYou.value, stremio.veraFresh.value, stremio.veraMoodRows.value, catalogs, stremio.layout.value)
        // (one more than fits across: the card cut off at the edge)
        val urls = pictures(stremio.continueWatching.value.map { it.title }, rows, veraPosterColumns(widthDp) + 1)
        val width = (veraPosterWidthDp(widthDp) * context.resources.displayMetrics.density).roundToInt()
        val height = (width * 1.5f).roundToInt()
        val loader = SingletonImageLoader.get(context)
        coroutineScope {
            urls.forEach { url ->
                // (asked for as the card asks for it, or Coil decodes it again: VeraBillboard.request)
                launch { loader.execute(ImageRequest.Builder(context).data(url).size(width, height).scale(Scale.FILL).precision(Precision.INEXACT).build()) }
            }
        }
    }
}
